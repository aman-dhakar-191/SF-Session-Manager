'use strict';

const NATIVE_HOST = 'com.sf_session_manager';
const API_VERSION = 'v60.0';

function parseUrl(value) {
  try { return new URL(value); } catch (_) { return null; }
}

function apiOriginForTab(tab) {
  const u = parseUrl(tab.url || '');
  if (!u || u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();

  // Lightning domain -> corresponding API/session domain.
  if (host.endsWith('.lightning.force.com')) {
    return `https://${host.replace(/\.lightning\.force\.com$/i, '.my.salesforce.com')}`;
  }

  // Salesforce Classic/API domain.
  if (host.endsWith('.my.salesforce.com')) return u.origin;

  // Salesforce Setup host -> corresponding org API/session domain.
  if (host.endsWith('.my.salesforce-setup.com')) {
    return `https://${host.replace(/\.my\.salesforce-setup\.com$/i, '.my.salesforce.com')}`;
  }

  // Other Salesforce domains are not assumed to map safely to an org API host.
  return null;
}

function isSalesforceApiOrigin(value) {
  const u = parseUrl(value);
  if (!u || u.protocol !== 'https:') return false;
  return /\.my\.salesforce\.com$/i.test(u.hostname);
}

async function getSid(apiOrigin) {
  if (!isSalesforceApiOrigin(apiOrigin)) {
    throw new Error('Unsupported Salesforce API domain.');
  }
  const cookie = await chrome.cookies.get({
    url: `${apiOrigin}/`,
    name: 'sid'
  });
  if (!cookie?.value) {
    throw new Error(`No Salesforce sid cookie found for ${new URL(apiOrigin).hostname}.`);
  }
  return cookie.value;
}

async function apiRequest(apiOrigin, sid, path) {
  const response = await fetch(`${apiOrigin}/services/data/${API_VERSION}/${path}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${sid}`
    },
    cache: 'no-store',
    credentials: 'omit'
  });

  const bodyText = await response.text();
  let body;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch (_) { body = null; }

  if (!response.ok) {
    const message = Array.isArray(body)
      ? (body[0]?.message || body[0]?.errorCode)
      : (body?.message || body?.error || null);
    if (response.status === 401) {
      throw new Error(message || 'Salesforce rejected this session (401).');
    }
    throw new Error(message || `Salesforce API returned HTTP ${response.status}.`);
  }
  if (!body) throw new Error('Salesforce returned an invalid JSON response.');
  return body;
}

async function query(apiOrigin, sid, soql) {
  return apiRequest(apiOrigin, sid, `query/?q=${encodeURIComponent(soql)}`);
}

async function inspectOrg(tab, apiOrigin) {
  try {
    const sid = await getSid(apiOrigin);
    const orgResult = await query(apiOrigin, sid, 'SELECT Id, Name, IsSandbox, OrganizationType FROM Organization LIMIT 1');
    const org = orgResult.records?.[0];
    if (!org?.Id) throw new Error('Organization query returned no organization record.');

    let identity = null;
    let identityWarning = null;
    try {
      const me = await apiRequest(apiOrigin, sid, 'chatter/users/me');
      identity = me.user || me;
    } catch (error) {
      identityWarning = `Current-user details unavailable: ${error.message}`;
    }

    const host = new URL(apiOrigin).hostname;
    const lightningHost = (() => {
      const tabHost = parseUrl(tab.url || '')?.hostname || '';
      return tabHost.toLowerCase().endsWith('.lightning.force.com') ? tabHost : null;
    })();

    return {
      ok: true,
      status: 'authenticated',
      sessionType: 'cookie-api',
      orgId: org.Id,
      orgName: org.Name || host,
      isSandbox: org.IsSandbox === true,
      orgType: org.OrganizationType || null,
      userId: identity?.id || identity?.Id || null,
      userName: identity?.name || identity?.Name || null,
      username: identity?.username || identity?.Username || null,
      apiOrigin,
      origin: apiOrigin,
      orgHost: host,
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || '',
      url: tab.url || '',
      lightningHost,
      identityWarning
    };
  } catch (error) {
    return {
      ok: true,
      status: 'session-error',
      orgHost: new URL(apiOrigin).hostname,
      apiOrigin,
      origin: apiOrigin,
      tabId: tab.id,
      windowId: tab.windowId,
      title: tab.title || '',
      url: tab.url || '',
      error: error.message || 'Could not authenticate with this Salesforce org.'
    };
  }
}

async function discoverTabs() {
  const tabs = await chrome.tabs.query({});
  const orgTabs = new Map();

  for (const tab of tabs) {
    if (tab.id == null) continue;
    const apiOrigin = apiOriginForTab(tab);
    if (!apiOrigin) continue;
    const key = apiOrigin.toLowerCase();
    const previous = orgTabs.get(key);
    // Prefer the active tab, then a Lightning tab, as the visible org representative.
    const score = (tab.active ? 2 : 0) + ((parseUrl(tab.url || '')?.hostname || '').includes('.lightning.') ? 1 : 0);
    if (!previous || score > previous.score) orgTabs.set(key, { tab, apiOrigin, score });
  }

  const results = [];
  for (const { tab, apiOrigin } of orgTabs.values()) {
    results.push(await inspectOrg(tab, apiOrigin));
  }
  return results;
}

const USER_LIMIT = 200;

// Escapes a value for a SOQL LIKE pattern inside single quotes.
function soqlLike(value) {
  return String(value).replace(/[\\'%_]/g, ch => `\\${ch}`);
}

// Without a search term: the first 200 active users by name. With one: up to
// 200 active users whose name, username or profile contains it, so users past
// the first 200 can still be found in large orgs.
// Integration and automation users: API-only profiles and Salesforce's own
// automated process user. Matched by profile name, so custom names that do not
// contain these words are not caught.
const INTEGRATION_PROFILE_WORDS = ['Integration', 'API Only'];

function soqlString(value) { return String(value).replace(/[\\']/g, ch => `\\${ch}`); }

function userFilterClause(filters = {}) {
  const parts = [];
  const profile = String(filters.profile || '').slice(0, 120);
  const role = String(filters.role || '').slice(0, 120);
  if (profile) parts.push(`Profile.Name = '${soqlString(profile)}'`);
  if (role === '(none)') parts.push('UserRoleId = null');
  else if (role) parts.push(`UserRole.Name = '${soqlString(role)}'`);
  if (filters.type === 'internal') parts.push("UserType = 'Standard'");
  if (filters.type === 'external') parts.push("UserType != 'Standard'");
  if (filters.hideIntegration) {
    parts.push("UserType != 'AutomatedProcess'");
    for (const word of INTEGRATION_PROFILE_WORDS) parts.push(`(NOT Profile.Name LIKE '%${soqlLike(word)}%')`);
  }
  return parts.map(p => ` AND ${p}`).join('');
}

// Profile and role names of all active users, for the filter menus. Best effort:
// an org where these grouped queries fail still gets the names from loaded users.
async function userFacets(apiOrigin, sid) {
  const names = async (soql) => {
    try {
      const r = await query(apiOrigin, sid, soql);
      return (r.records || []).map(rec => rec.n).filter(Boolean).sort((a, b) => a.localeCompare(b));
    } catch (_) { return null; }
  };
  const [profiles, roles] = await Promise.all([
    names('SELECT Profile.Name n FROM User WHERE IsActive = true GROUP BY Profile.Name LIMIT 500'),
    names('SELECT UserRole.Name n FROM User WHERE IsActive = true GROUP BY UserRole.Name LIMIT 500')
  ]);
  return { profiles, roles };
}

async function queryUsers(apiOrigin, search, filters, withFacets) {
  const sid = await getSid(apiOrigin);
  const term = String(search || '').trim().slice(0, 80);
  const filter = (term
    ? ` AND (Name LIKE '%${soqlLike(term)}%' OR Username LIKE '%${soqlLike(term)}%' OR Profile.Name LIKE '%${soqlLike(term)}%')`
    : '') + userFilterClause(filters || {});
  const soql = `SELECT Id, Name, Username, Email, ProfileId, Profile.Name, UserRole.Name, Manager.Name, IsActive, UserType FROM User WHERE IsActive = true${filter} ORDER BY Name LIMIT ${USER_LIMIT}`;
  const [result, facets] = await Promise.all([
    query(apiOrigin, sid, soql),
    withFacets ? userFacets(apiOrigin, sid) : null
  ]);
  const records = result.records || [];
  return {
    ok: true,
    truncated: records.length >= USER_LIMIT,
    facets,
    users: records.map(user => ({
      Id: user.Id,
      Name: user.Name,
      Username: user.Username,
      Profile: user.Profile ? { Id: user.ProfileId, Name: user.Profile.Name } : null,
      UserRole: user.UserRole ? { Name: user.UserRole.Name } : null,
      Email: user.Email || '',
      Manager: user.Manager ? { Name: user.Manager.Name } : null,
      IsActive: user.IsActive,
      UserType: user.UserType
    }))
  };
}

// ---- Access comparison (read only). Uses the admin session already used for
// the user list and reads only permission metadata: PermissionSetAssignment,
// PermissionSet (system permission checkboxes), ObjectPermissions and
// FieldPermissions. Nothing is written to Salesforce or stored.
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const SOQL_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const OBJECT_PERMS = ['Read', 'Create', 'Edit', 'Delete', 'ViewAllRecords', 'ModifyAllRecords'];
const ACCESS_ROW_CAP = 50000;

async function queryAll(apiOrigin, sid, soql, max = ACCESS_ROW_CAP) {
  let page = await query(apiOrigin, sid, soql);
  const records = [...(page.records || [])];
  while (!page.done && page.nextRecordsUrl && records.length < max) {
    page = await apiRequest(apiOrigin, sid, page.nextRecordsUrl.replace(/^\/services\/data\/v[\d.]+\//, ''));
    records.push(...(page.records || []));
  }
  return { records, capped: !page.done };
}

const idList = ids => ids.filter(id => SOQL_ID.test(id)).map(id => `'${id}'`).join(',');
const permLabel = name => name.replace(/^Permissions/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

// What each user can do, as the union of every permission set they have
// (their profile's own permission set and permission set groups included).
async function userAccess(apiOrigin, sid, userIds) {
  const users = await query(apiOrigin, sid,
    `SELECT Id, Name, Username, Profile.Name, UserRole.Name, UserType FROM User WHERE Id IN (${idList(userIds)})`);
  const assignments = await queryAll(apiOrigin, sid,
    `SELECT AssigneeId, PermissionSetId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Type FROM PermissionSetAssignment WHERE AssigneeId IN (${idList(userIds)})`);
  const byUser = new Map(userIds.map(id => [id, { setIds: new Set(), sets: [], objects: new Map(), fields: new Map(), system: new Set() }]));
  const userKey = id => userIds.find(u => u.slice(0, 15) === String(id).slice(0, 15));
  for (const a of assignments.records) {
    const entry = byUser.get(userKey(a.AssigneeId));
    if (!entry) continue;
    entry.setIds.add(a.PermissionSetId);
    if (!a.PermissionSet?.IsOwnedByProfile) entry.sets.push(a.PermissionSet?.Label || a.PermissionSetId);
  }
  const allSets = [...new Set([...byUser.values()].flatMap(e => [...e.setIds]))];
  const owners = setId => [...byUser.values()].filter(e => e.setIds.has(setId));
  let capped = assignments.capped;
  if (allSets.length) {
    const inSets = idList(allSets);
    const [objects, fields, describe] = await Promise.all([
      queryAll(apiOrigin, sid, `SELECT ParentId, SobjectType, ${OBJECT_PERMS.map(p => 'Permissions' + p).join(', ')} FROM ObjectPermissions WHERE ParentId IN (${inSets})`),
      queryAll(apiOrigin, sid, `SELECT ParentId, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${inSets})`),
      apiRequest(apiOrigin, sid, 'sobjects/PermissionSet/describe')
    ]);
    capped = capped || objects.capped || fields.capped;
    for (const row of objects.records) {
      for (const e of owners(row.ParentId)) {
        const have = e.objects.get(row.SobjectType) || new Set();
        OBJECT_PERMS.forEach(p => { if (row['Permissions' + p]) have.add(p); });
        e.objects.set(row.SobjectType, have);
      }
    }
    for (const row of fields.records) {
      const level = row.PermissionsEdit ? 2 : row.PermissionsRead ? 1 : 0;
      for (const e of owners(row.ParentId)) e.fields.set(row.Field, Math.max(e.fields.get(row.Field) || 0, level));
    }
    // System permissions: the PermissionsXxx checkboxes on PermissionSet, read
    // in chunks so the query URL stays short.
    const names = (describe.fields || []).filter(f => f.type === 'boolean' && /^Permissions/.test(f.name)).map(f => f.name);
    for (let i = 0; i < names.length; i += 80) {
      const chunk = names.slice(i, i + 80);
      const rows = await query(apiOrigin, sid, `SELECT Id, ${chunk.join(', ')} FROM PermissionSet WHERE Id IN (${inSets})`);
      for (const row of rows.records || []) {
        for (const e of owners(row.Id)) chunk.forEach(n => { if (row[n]) e.system.add(permLabel(n)); });
      }
    }
  }
  return { users: users.records || [], byUser, capped };
}

async function compareUsers(apiOrigin, aId, bId) {
  if (!USER_ID.test(aId) || !USER_ID.test(bId) || aId === bId) throw new Error('Pick two different users to compare.');
  const sid = await getSid(apiOrigin);
  const { users, byUser, capped } = await userAccess(apiOrigin, sid, [aId, bId]);
  const info = id => {
    const u = users.find(x => x.Id.slice(0, 15) === id.slice(0, 15)) || {};
    return { Id: id, Name: u.Name || id, Username: u.Username || '', profile: u.Profile?.Name || '', role: u.UserRole?.Name || '', type: u.UserType || '' };
  };
  const A = byUser.get(aId), B = byUser.get(bId);
  const onlyIn = (x, y) => [...x].filter(v => !y.has(v)).sort((p, q) => p.localeCompare(q));
  const objects = [...new Set([...A.objects.keys(), ...B.objects.keys()])].sort()
    .map(name => {
      const a = OBJECT_PERMS.filter(p => A.objects.get(name)?.has(p));
      const b = OBJECT_PERMS.filter(p => B.objects.get(name)?.has(p));
      return { name, a, b };
    }).filter(o => o.a.join() !== o.b.join());
  const LEVEL = ['None', 'Read', 'Edit'];
  const fields = [...new Set([...A.fields.keys(), ...B.fields.keys()])].sort()
    .map(name => ({ name, a: LEVEL[A.fields.get(name) || 0], b: LEVEL[B.fields.get(name) || 0] }))
    .filter(f => f.a !== f.b);
  return {
    ok: true,
    a: info(aId), b: info(bId), capped,
    permissionSets: { onlyA: onlyIn(new Set(A.sets), new Set(B.sets)), onlyB: onlyIn(new Set(B.sets), new Set(A.sets)) },
    system: { onlyA: onlyIn(A.system, B.system), onlyB: onlyIn(B.system, A.system) },
    objects, fields
  };
}

// ---- Why can this user see this record (read only). Reads the user's access
// level for one record, that record's owner and share rows, and the user's
// permissions on that one object. Nothing is written or stored.
const SHARING_LABEL = {
  Private: 'Private', Read: 'Public Read Only', ReadWrite: 'Public Read/Write', ReadWriteTransfer: 'Public Read/Write/Transfer',
  FullAccess: 'Public Full Access', ControlledByParent: 'Controlled by Parent', ControlledByCampaign: 'Controlled by Campaign',
  ControlledByLeadOrContact: 'Controlled by Lead or Contact'
};
// What each share row cause means, and which group of checks it belongs to.
const ROW_CAUSE = {
  Owner: ['owner', 'as the owner'], Manual: ['manual', 'by a manual share'], Rule: ['rule', 'by a sharing rule'],
  GuestRule: ['rule', 'by a guest user sharing rule'], Team: ['team', 'through the account or opportunity team'],
  Territory: ['territory', 'through a territory'], TerritoryRule: ['territory', 'through a territory rule'],
  TerritoryManual: ['territory', 'through a manual territory assignment'],
  ImplicitChild: ['implicit', 'through access to the parent account'], ImplicitParent: ['implicit', 'through access to a child record'],
  ImplicitPerson: ['implicit', 'through the person account'], RelatedPortalUser: ['implicit', 'as a related portal user']
};
const SHARE_GROUPS = [
  ['rule', 'Sharing rules'], ['manual', 'Manual shares'], ['team', 'Account and opportunity teams'],
  ['territory', 'Territories'], ['implicit', 'Implicit sharing'], ['other', 'Other sharing']
];
// Standard objects whose sharing can be "Controlled by Parent", and the field
// that points at the parent. Custom detail objects are found from describe.
const PARENT_FIELD = {
  Contact: 'AccountId', Order: 'AccountId', Asset: 'AccountId', Quote: 'OpportunityId', QuoteLineItem: 'QuoteId',
  OpportunityLineItem: 'OpportunityId', OrderItem: 'OrderId', ContractLineItem: 'ServiceContractId'
};
// Records an account's sharing also opens up, and the AccountShare field for each.
const ACCOUNT_CHILD_LEVEL = { Opportunity: 'OpportunityAccessLevel', Case: 'CaseAccessLevel', Contact: 'ContactAccessLevel' };
const LEVEL_TEXT = { Read: 'Read only', Edit: 'Read/Write', All: 'Full access', None: 'no access' };
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const listText = items => items.length <= 1 ? (items[0] || '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const profileLabel = name => /profile$/i.test(name || '') ? `the ${name}` : `the ${name || "user's"} profile`;
const capital = t => t ? t[0].toUpperCase() + t.slice(1) : t;
const sameId = (a, b) => !!a && !!b && String(a).slice(0, 15) === String(b).slice(0, 15);

async function recordAccess(apiOrigin, userId, recordId, objectName) {
  if (!USER_ID.test(userId) || !SOQL_ID.test(recordId) || !OBJECT_NAME.test(objectName)) {
    throw new Error('Open a record page in your admin tab first.');
  }
  const sid = await getSid(apiOrigin);
  const ctx = accessContext(apiOrigin, sid, userId);
  const user = await ctx.user();
  const result = await analyzeRecord(ctx, objectName, recordId, 0);
  return {
    ok: true,
    user: { Id: userId, Name: user?.Name || userId, role: user?.UserRole?.Name || '', profile: user?.Profile?.Name || '' },
    ...result
  };
}

// Everything about the user that doesn't depend on the record, loaded once.
function accessContext(apiOrigin, sid, userId) {
  const memo = new Map();
  const once = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };
  const rows = async soql => (await query(apiOrigin, sid, soql)).records || [];
  const tryRows = async soql => { try { return await rows(soql); } catch (_) { return null; } };
  const ctx = {
    userId, rows, tryRows,
    all: async soql => (await queryAll(apiOrigin, sid, soql)).records || [],
    describe: name => once(`describe:${name}`, () => apiRequest(apiOrigin, sid, `sobjects/${name}/describe`).catch(() => null)),
    user: () => once('user', async () => (await rows(`SELECT Id, Name, UserRoleId, UserRole.Name, UserType, Profile.Name FROM User WHERE Id = '${userId}'`))[0] || null),
    roles: () => once('roles', async () => {
      const map = new Map();
      (await ctx.all('SELECT Id, Name, ParentRoleId FROM UserRole')).forEach(r => map.set(r.Id, r));
      return map;
    }),
    // Permission sets the user holds: the profile's, their own, and the
    // combined set behind each permission set group, plus the group's parts.
    perms: () => once('perms', async () => {
      const base = 'PermissionSetId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name';
      const assigned = await ctx.all(`SELECT ${base}, PermissionSetGroupId, PermissionSetGroup.MasterLabel, PermissionSetGroup.Status FROM PermissionSetAssignment WHERE AssigneeId = '${userId}'`)
        .catch(() => ctx.all(`SELECT ${base} FROM PermissionSetAssignment WHERE AssigneeId = '${userId}'`));
      const groupIds = idList(assigned.map(a => a.PermissionSetGroupId).filter(Boolean));
      const parts = groupIds ? (await ctx.tryRows(`SELECT PermissionSetGroupId, PermissionSetId, PermissionSet.Label FROM PermissionSetGroupComponent WHERE PermissionSetGroupId IN (${groupIds})`)) || [] : [];
      return { assigned, parts };
    }),
    groups: () => once('groups', () => userGroups(ctx))
  };
  return ctx;
}

// The user's role and the roles above it.
async function roleChain(ctx, roleId) {
  const roles = await ctx.roles();
  const chain = [];
  for (let id = roleId; id && roles.has(id) && chain.length < 100; id = roles.get(id).ParentRoleId) chain.push(roles.get(id));
  return chain;
}

// Every group that counts as the user for sharing: their role group, the
// "role and subordinates" groups of their role and the roles above it, All
// Internal Users, and any public group or queue that holds them, directly or
// through another group. Each id maps to how they got in.
async function userGroups(ctx) {
  const user = await ctx.user();
  const via = new Map();
  if (user?.UserRoleId) {
    const chain = await roleChain(ctx, user.UserRoleId);
    const ids = idList(chain.map(r => r.Id));
    const roleGroups = ids ? (await ctx.tryRows(`SELECT Id, Type, RelatedId FROM Group WHERE RelatedId IN (${ids}) AND Type IN ('Role', 'RoleAndSubordinates', 'RoleAndSubordinatesInternal')`)) || [] : [];
    for (const g of roleGroups) {
      if (g.Type === 'Role' && !sameId(g.RelatedId, user.UserRoleId)) continue;
      if (g.Type === 'RoleAndSubordinatesInternal' && user.UserType && user.UserType !== 'Standard') continue;
      via.set(g.Id, `through their role, ${user.UserRole?.Name || 'their role'}`);
    }
  }
  if (!user?.UserType || user.UserType === 'Standard') {
    const org = (await ctx.tryRows("SELECT Id FROM Group WHERE Type = 'Organization' LIMIT 1")) || [];
    org.forEach(g => via.set(g.Id, 'as an internal user'));
  }
  let frontier = [ctx.userId, ...via.keys()];
  for (let level = 0; level < 6 && frontier.length; level++) {
    const next = [];
    for (let i = 0; i < frontier.length; i += 200) {
      const members = (await ctx.tryRows(`SELECT GroupId, UserOrGroupId FROM GroupMember WHERE UserOrGroupId IN (${idList(frontier.slice(i, i + 200))})`)) || [];
      for (const m of members) {
        if (via.has(m.GroupId)) continue;
        via.set(m.GroupId, sameId(m.UserOrGroupId, ctx.userId) ? 'as a direct member' : 'through a group or role inside it');
        next.push(m.GroupId);
      }
    }
    frontier = next;
  }
  return via;
}

async function groupLabels(ctx, ids) {
  const names = new Map();
  const list = idList(ids);
  if (!list) return names;
  const rows = (await ctx.tryRows(`SELECT Id, Name, DeveloperName, Type, Related.Name FROM Group WHERE Id IN (${list})`)) || [];
  for (const g of rows) {
    const name = g.Name || g.DeveloperName;
    if (g.Type === 'Role') names.set(g.Id, `the ${g.Related?.Name || name} role`);
    else if (/^RoleAndSubordinates/.test(g.Type)) names.set(g.Id, `the ${g.Related?.Name || name} role and its subordinates`);
    else if (g.Type === 'Organization') names.set(g.Id, 'All Internal Users');
    else if (g.Type === 'Queue') names.set(g.Id, `the ${name} queue`);
    else if (g.Type === 'Territory' || g.Type === 'TerritoryAndSubordinates') names.set(g.Id, `the ${name} territory`);
    else names.set(g.Id, `the ${name} group`);
  }
  return names;
}

// Object permissions for one object, with where each one comes from.
async function objectAccess(ctx, objectName) {
  const { assigned, parts } = await ctx.perms();
  const setIds = assigned.map(a => a.PermissionSetId);
  const partIds = parts.map(p => p.PermissionSetId).filter(id => String(id).startsWith('0PS'));
  const ids = idList([...setIds, ...partIds]);
  if (!ids) return null;
  const [objectRows, systemRows] = await Promise.all([
    ctx.rows(`SELECT ParentId, PermissionsRead, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE ParentId IN (${ids}) AND SobjectType = '${objectName}'`),
    ctx.rows(`SELECT Id, PermissionsViewAllData, PermissionsModifyAllData FROM PermissionSet WHERE Id IN (${idList(setIds)}) AND (PermissionsViewAllData = true OR PermissionsModifyAllData = true)`)
  ]);
  const byId = new Map(objectRows.map(r => [r.ParentId, r]));
  const out = { read: [], edit: [], del: [], viewAll: [], modifyAll: [], viewAllData: [], modifyAllData: [], muted: [], outdated: [] };
  const add = (row, name) => {
    if (row.PermissionsRead) out.read.push(name);
    if (row.PermissionsEdit) out.edit.push(name);
    if (row.PermissionsDelete) out.del.push(name);
    if (row.PermissionsViewAllRecords) out.viewAll.push(name);
    if (row.PermissionsModifyAllRecords) out.modifyAll.push(name);
  };
  for (const a of assigned) {
    if (a.PermissionSetGroupId) {
      const label = `the ${a.PermissionSetGroup?.MasterLabel || 'unnamed'} permission set group`;
      if (a.PermissionSetGroup?.Status && a.PermissionSetGroup.Status !== 'Updated') out.outdated.push(label);
      const mine = parts.filter(p => p.PermissionSetGroupId === a.PermissionSetGroupId && byId.has(p.PermissionSetId));
      const from = key => mine.filter(p => byId.get(p.PermissionSetId)[key]).map(p => p.PermissionSet?.Label || p.PermissionSetId);
      const combined = byId.get(a.PermissionSetId);
      // The group's combined set is what counts (it has muting applied). If
      // Salesforce returns no row for it, fall back to its parts.
      const row = combined || mine.reduce((acc, p) => {
        const r = byId.get(p.PermissionSetId);
        for (const k of Object.keys(r)) if (k.startsWith('Permissions') && r[k]) acc[k] = true;
        return acc;
      }, {});
      const readers = from('PermissionsRead');
      add(row, readers.length ? `${label} (through ${listText(readers)})` : label);
      if (combined && !combined.PermissionsRead && readers.length) out.muted.push(`${label} mutes Read that ${listText(readers)} would give`);
    } else {
      const row = byId.get(a.PermissionSetId);
      if (row) add(row, a.PermissionSet?.IsOwnedByProfile ? profileLabel(a.PermissionSet.Profile?.Name) : `the ${a.PermissionSet?.Label || a.PermissionSetId} permission set`);
    }
  }
  const nameOf = id => {
    const a = assigned.find(x => x.PermissionSetId === id);
    if (a?.PermissionSetGroupId) return `the ${a.PermissionSetGroup?.MasterLabel} permission set group`;
    return a?.PermissionSet?.IsOwnedByProfile ? profileLabel(a.PermissionSet.Profile?.Name) : `the ${a?.PermissionSet?.Label || id} permission set`;
  };
  for (const s of systemRows) {
    if (s.PermissionsModifyAllData) out.modifyAllData.push(nameOf(s.Id));
    else if (s.PermissionsViewAllData) out.viewAllData.push(nameOf(s.Id));
  }
  return out;
}

async function parentFieldOf(ctx, objectName, describe) {
  if (PARENT_FIELD[objectName]) return { field: PARENT_FIELD[objectName], object: null };
  const masters = (describe?.fields || [])
    .filter(f => f.type === 'reference' && f.cascadeDelete && f.relationshipOrder != null && f.referenceTo?.length === 1)
    .sort((a, b) => (a.relationshipOrder || 0) - (b.relationshipOrder || 0));
  return masters[0] ? { field: masters[0].name, object: masters[0].referenceTo[0] } : null;
}

async function analyzeRecord(ctx, objectName, recordId, depth) {
  const user = await ctx.user();
  const external = !!user?.UserType && user.UserType !== 'Standard';
  const checks = [];
  const check = (result, title, detail = '') => checks.push({ result, title, detail });
  const describe = await ctx.describe(objectName);
  const fieldNames = new Set((describe?.fields || []).map(f => f.name));
  const label = describe?.label || objectName;

  const [access, entity, perms] = await Promise.all([
    ctx.rows(`SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, MaxAccessLevel FROM UserRecordAccess WHERE UserId = '${ctx.userId}' AND RecordId = '${recordId}'`).then(r => r[0] || null),
    ctx.tryRows(`SELECT InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = '${objectName}'`).then(r => r?.[0] || null),
    objectAccess(ctx, objectName)
  ]);
  const model = (external ? entity?.ExternalSharingModel : entity?.InternalSharingModel) || '';
  const byParent = model === 'ControlledByParent';
  const parentInfo = byParent ? await parentFieldOf(ctx, objectName, describe) : null;
  const accountChild = ACCOUNT_CHILD_LEVEL[objectName] && fieldNames.has('AccountId');

  // The record itself: owner, parent and account.
  const fields = ['Id'];
  if (fieldNames.has('OwnerId')) fields.push('OwnerId');
  if (fieldNames.has('Name')) fields.push('Name');
  if (parentInfo?.field && fieldNames.has(parentInfo.field)) fields.push(parentInfo.field);
  if (accountChild) fields.push('AccountId');
  const record = (await ctx.tryRows(`SELECT ${[...new Set(fields)].join(', ')} FROM ${objectName} WHERE Id = '${recordId}'`))?.[0] || null;

  // 1. Object permissions.
  if (!perms) check('unknown', `Object permissions on ${label}`, 'I could not read their profile or permission sets.');
  else {
    const levels = [['Read', perms.read], ['Edit', perms.edit], ['Delete', perms.del]];
    if (perms.read.length) {
      // "Read and Edit from the profile. Delete from the Sales permission set."
      const bySource = new Map();
      levels.forEach(([n, sources]) => sources.forEach(src => bySource.set(src, [...(bySource.get(src) || []), n])));
      const lines = new Map();
      bySource.forEach((names, src) => { const k = listText(names); lines.set(k, [...(lines.get(k) || []), src]); });
      check('grants', `Read on ${label}: yes`, [...lines].map(([what, srcs]) => `${what} from ${listText(srcs)}.`).join(' '));
    }
    else check('blocks', `Read on ${label}: no`, `Their profile, permission sets and permission set groups don't give Read on ${label}, so no sharing can open this record to them.`);
    perms.muted.forEach(m => check('blocks', 'Muted in a permission set group', `${capital(m)}.`));
    perms.outdated.forEach(g => check('unknown', 'Permission set group is recalculating', `${g} isn't up to date, so its permissions may change.`));
    const all = [
      ...perms.modifyAllData.map(s => `Modify All Data from ${s}`), ...perms.viewAllData.map(s => `View All Data from ${s}`),
      ...perms.modifyAll.map(s => `Modify All on ${label} from ${s}`), ...perms.viewAll.map(s => `View All on ${label} from ${s}`)
    ];
    if (all.length) check('grants', 'View All or Modify All', `${all.join('. ')}. This opens every ${label} to them.`);
    else check('none', 'View All or Modify All', `No View All Data, Modify All Data, or View All or Modify All on ${label}.`);
  }

  // 2. Organization-wide default.
  if (model) {
    const text = SHARING_LABEL[model] || model;
    const who = external ? 'external' : 'internal';
    if (/^(Read|ReadWrite|ReadWriteTransfer|FullAccess)$/.test(model)) check('grants', `Org-wide default: ${text}`, `The ${who} default opens every ${label} to them.`);
    else if (byParent) check('none', `Org-wide default: ${text}`, `Access to a ${label} comes from access to its parent record, checked below.`);
    else check('none', `Org-wide default: ${text}`, `The ${who} default gives no access by itself, so it comes down to ownership, the role hierarchy and sharing.`);
  } else check('unknown', 'Org-wide default', `I could not read the sharing setting for ${label}.`);

  const groups = await ctx.groups();
  // 3. Ownership and the role hierarchy (not used when the parent controls access).
  if (!byParent && record?.OwnerId) {
    const ownerId = record.OwnerId;
    if (sameId(ownerId, ctx.userId)) check('grants', 'Owner', 'They own this record.');
    else if (String(ownerId).startsWith('00G')) {
      const name = (await groupLabels(ctx, [ownerId])).get(ownerId) || 'a queue';
      if (groups.has(ownerId)) check('grants', 'Owner', `${capital(name)} owns it, and they're a member.`);
      else check('none', 'Owner', `${capital(name)} owns it, and they're not a member.`);
    } else {
      const owner = (await ctx.tryRows(`SELECT Id, Name, UserRoleId, UserRole.Name FROM User WHERE Id = '${ownerId}'`))?.[0];
      check('none', 'Owner', `${owner?.Name || 'Someone else'} owns it.`);
      if (!user?.UserRoleId) check('none', 'Role hierarchy', 'They have no role, so the role hierarchy gives them nothing.');
      else if (!owner?.UserRoleId) check('none', 'Role hierarchy', `${owner?.Name || 'The owner'} has no role, so no one gets access through the hierarchy.`);
      else {
        const chain = await roleChain(ctx, owner.UserRoleId);
        const above = chain.slice(1).some(r => sameId(r.Id, user.UserRoleId));
        const custom = /__c$/.test(objectName);
        if (above) check('grants', 'Role hierarchy', `Their role, ${user.UserRole?.Name}, is above the owner's role, ${owner.UserRole?.Name}.${custom ? ` This counts only if ${label} has "Grant Access Using Hierarchies" on.` : ''}`);
        else check('none', 'Role hierarchy', `Their role, ${user.UserRole?.Name}, isn't above the owner's role, ${owner.UserRole?.Name}.`);
      }
    }
  }

  // 4. Share rows on the record: sharing rules, manual shares, teams, territories.
  if (!byParent) {
    const custom = /__c$/.test(objectName);
    const shareObject = custom ? objectName.replace(/__c$/, '__Share') : `${objectName}Share`;
    const shareField = custom ? 'ParentId' : `${objectName}Id`;
    const levelField = custom ? 'AccessLevel' : `${objectName}AccessLevel`;
    const shares = await ctx.tryRows(`SELECT UserOrGroupId, RowCause, ${levelField} FROM ${shareObject} WHERE ${shareField} = '${recordId}' LIMIT 1000`);
    if (shares == null) check('unknown', 'Sharing', `I could not read the sharing table for ${label}.`);
    else {
      const names = await groupLabels(ctx, shares.filter(s => String(s.UserOrGroupId).startsWith('00G')).map(s => s.UserOrGroupId));
      const found = new Map(SHARE_GROUPS.map(([k]) => [k, { mine: [], others: 0 }]));
      for (const s of shares) {
        if (s.RowCause === 'Owner') continue;
        const [kind, how] = ROW_CAUSE[s.RowCause] || ['other', `(${s.RowCause})`];
        const level = LEVEL_TEXT[s[levelField]] || s[levelField] || '';
        const slot = found.get(kind);
        if (sameId(s.UserOrGroupId, ctx.userId)) slot.mine.push(`Shared with them directly ${how}${level ? ` (${level})` : ''}.`);
        else if (groups.has(s.UserOrGroupId)) slot.mine.push(`Shared with ${names.get(s.UserOrGroupId) || 'a group they are in'} ${how}${level ? ` (${level})` : ''}. They're in it ${groups.get(s.UserOrGroupId)}.`);
        else slot.others++;
      }
      for (const [kind, title] of SHARE_GROUPS) {
        const { mine, others } = found.get(kind);
        if (mine.length) check('grants', title, mine.join(' '));
        else if (others) check('none', title, `${others} share${others === 1 ? '' : 's'} on this record, none to them or a group, role or queue they're in.`);
        else if (['rule', 'manual', 'team'].includes(kind)) check('none', title, 'None on this record.');
      }
    }
  }

  // 5. Opportunities, cases and contacts also open up through their account.
  if (!byParent && accountChild && record?.AccountId) {
    const field = ACCOUNT_CHILD_LEVEL[objectName];
    const rowsA = await ctx.tryRows(`SELECT UserOrGroupId, RowCause, ${field} FROM AccountShare WHERE AccountId = '${record.AccountId}' LIMIT 1000`);
    const mine = (rowsA || []).filter(s => (sameId(s.UserOrGroupId, ctx.userId) || groups.has(s.UserOrGroupId)) && s[field] && s[field] !== 'None');
    const title = `Access through the account`;
    if (rowsA == null) check('unknown', title, 'I could not read the account\'s sharing.');
    else if (mine.length) {
      const best = mine.map(s => s[field]).includes('Edit') ? 'Edit' : mine.map(s => s[field]).includes('All') ? 'All' : 'Read';
      check('grants', title, `Their access to the account gives ${LEVEL_TEXT[best] || best} on its ${label} records.`);
    } else check('none', title, `Their access to the account doesn't extend to its ${label} records.`);
  }

  // 6. Controlled by Parent: access to this record is access to the parent.
  let parent = null;
  if (byParent) {
    const pid = parentInfo?.field ? record?.[parentInfo.field] : null;
    let pObject = parentInfo?.object;
    if (pid && !pObject) {
      const ref = (describe?.fields || []).find(f => f.name === parentInfo.field)?.referenceTo || [];
      pObject = ref[0] || null;
    }
    if (!pid || !pObject || !OBJECT_NAME.test(pObject)) check('unknown', 'Parent record', `${label} is controlled by its parent, but I couldn't find the parent of this record.`);
    else if (depth >= 2) check('unknown', 'Parent record', `${label} is controlled by its parent ${pObject}. Open that record to check it.`);
    else {
      parent = await analyzeRecord(ctx, pObject, pid, depth + 1);
      const pName = parent.name ? ` "${parent.name}"` : '';
      if (parent.access.read) check('grants', `Parent ${parent.label}: can see it`, `${label} is controlled by its parent, and they can see the ${parent.label}${pName}${parent.access.edit ? ' and edit it' : ''}.`);
      else check('blocks', `Parent ${parent.label}: can't see it`, `${label} is controlled by its parent, and they can't see the ${parent.label}${pName}. The reasons are under it below.`);
    }
  }

  const readAccess = !!access?.HasReadAccess;
  if (readAccess && !checks.some(c => c.result === 'grants' && !/^Read on /.test(c.title))) {
    check('unknown', 'Something else gives access', 'Salesforce says they can see it, but none of the checks above explain it. It may be an Experience Cloud sharing set, a territory model, implicit sharing from a related record, or a nested group deeper than I follow.');
  }
  return {
    object: objectName, label, recordId, name: record?.Name || '',
    access: { read: readAccess, edit: !!access?.HasEditAccess, del: !!access?.HasDeleteAccess, level: access?.MaxAccessLevel || 'None' },
    checks, parent
  };
}

// ---- Experience Cloud: the sites (Networks) an external user belongs to, and
// their Contact, which Salesforce's "Log in to Experience as User" needs.
async function userSites(apiOrigin, userId) {
  if (!USER_ID.test(userId)) throw new Error('Invalid Salesforce User ID.');
  const sid = await getSid(apiOrigin);
  const user = (await query(apiOrigin, sid, `SELECT Id, ContactId FROM User WHERE Id = '${userId}'`)).records?.[0];
  if (!user?.ContactId) throw new Error('This user has no Contact, so they are not an Experience Cloud user.');
  const members = (await query(apiOrigin, sid,
    `SELECT NetworkId, Network.Name, Network.Status FROM NetworkMember WHERE MemberId = '${userId}' ORDER BY Network.Name LIMIT 50`)).records || [];
  return {
    ok: true,
    contactId: user.ContactId,
    sites: members.map(m => ({ id: m.NetworkId, name: m.Network?.Name || m.NetworkId, status: m.Network?.Status || '' }))
  };
}

// ---- Personas: find the user in this org who best matches a saved persona.
// The same person's username usually differs only by a sandbox suffix
// (jane@acme.com in production, jane@acme.com.uat in a sandbox), so the part
// before the @ is the strongest signal, then profile and role.
async function findPersona(apiOrigin, persona) {
  const p = persona || {};
  const username = String(p.username || '').slice(0, 254);
  const local = username.includes('@') ? username.split('@')[0] : '';
  const profile = String(p.profile || '').slice(0, 120);
  const role = String(p.role || '').slice(0, 120);
  const where = [];
  if (local) where.push(`Username LIKE '${soqlLike(local)}@%'`);
  if (profile) where.push(`Profile.Name = '${soqlString(profile)}'`);
  if (!where.length) throw new Error('This persona has no username or profile to match on.');
  const sid = await getSid(apiOrigin);
  const result = await query(apiOrigin, sid,
    `SELECT Id, Name, Username, Email, ProfileId, Profile.Name, UserRole.Name, Manager.Name, UserType FROM User WHERE IsActive = true AND (${where.join(' OR ')}) ORDER BY Name LIMIT 100`);
  const sameBase = (a, b) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.');
  const scored = (result.records || []).map(u => {
    const un = String(u.Username || '').toLowerCase();
    let score = 0; const why = [];
    if (username && sameBase(un, username.toLowerCase())) { score += 100; why.push('same username'); }
    else if (local && un.split('@')[0] === local.toLowerCase()) { score += 60; why.push('same name before the @'); }
    if (profile && u.Profile?.Name === profile) { score += 20; why.push('same profile'); }
    if (role && u.UserRole?.Name === role) { score += 10; why.push('same role'); }
    return {
      user: { Id: u.Id, Name: u.Name, Username: u.Username, Profile: u.Profile ? { Id: u.ProfileId, Name: u.Profile.Name } : null, UserRole: u.UserRole ? { Name: u.UserRole.Name } : null, Email: u.Email || '', Manager: u.Manager ? { Name: u.Manager.Name } : null, IsActive: true, UserType: u.UserType },
      score, why: why.join(', ')
    };
  }).filter(m => m.score > 0).sort((a, b) => b.score - a.score || a.user.Name.localeCompare(b.user.Name));
  return { ok: true, matches: scored.slice(0, 5) };
}

// Login As: count Login actions in every frame of the sender's tab; click only
// when exactly one exists across all frames.
async function runLoginAs(tabId) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId })) || [];
  const results = await Promise.all(frames.map(f =>
    chrome.tabs.sendMessage(tabId, { type: 'SFSM_FRAME_LOGIN', mode: 'count' }, { frameId: f.frameId })
      .then(r => ({ frameId: f.frameId, count: r?.count || 0, helper: true }),
            () => ({ frameId: f.frameId, count: 0, helper: false }))
  ));
  const total = results.reduce((sum, r) => sum + r.count, 0);
  const summary = { total, frames: results.length, withHelper: results.filter(r => r.helper).length };
  if (total !== 1) return { clicked: false, ...summary };
  const target = results.find(r => r.count === 1);
  const r = await chrome.tabs.sendMessage(tabId, { type: 'SFSM_FRAME_LOGIN', mode: 'click' }, { frameId: target.frameId });
  return { clicked: !!r?.clicked, ...summary };
}

// Isolated profiles share the admin's server-side session (handed over via
// frontdoor), so a normal Salesforce logout there would also log the admin out
// in the main profile. In profiles flagged as isolated (see below), redirect logout to a
// page that offers to close the window instead.
async function applyLogoutGuard() {
  try {
    const { sfsmIsolated } = await chrome.storage.local.get('sfsmIsolated');
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: sfsmIsolated ? [{
        id: 1,
        priority: 1,
        action: { type: 'redirect', redirect: { extensionPath: '/logout-blocked.html' } },
        condition: {
          regexFilter: '^https://[^/]+\\.(salesforce|force|salesforce-setup)\\.com/secur/logout\\.jsp',
          resourceTypes: ['main_frame']
        }
      }] : []
    });
  } catch (_) {}
}
applyLogoutGuard();

// An isolated profile is recognised by the one-time sign-in page it was
// started on (http://127.0.0.1:<port>/launch/<token>, served once from the
// helper's memory; older helpers used file:///.../launch-<hex>.html). Once
// seen, the profile stays flagged, which arms the logout guard above. The
// page's #fragment carries the org, user and environment shown in the window
// banner (login-as-helper.js).
const SIGNIN_PAGE = /^(?:http:\/\/127\.0\.0\.1:\d{1,5}\/launch\/[a-f0-9]{64}(?:#.*)?|file:\/\/\/.*\/launch-[a-f0-9]{32}\.html(?:[?#].*)?)$/i;
const WINDOW_ENVS = new Set(['production', 'sandbox', 'developer', 'scratch']);
function windowInfoFrom(url) {
  try {
    const h = new URLSearchParams(new URL(url).hash.slice(1));
    const pick = (key, max) => String(h.get(key) || '').slice(0, max);
    const env = pick('env', 20);
    const key = pick('key', 24);
    const host = pick('host', 200);
    const su = pick('su', 2200);
    const info = {
      org: pick('org', 90), user: pick('user', 90), username: pick('username', 254),
      env: WINDOW_ENVS.has(env) ? env : '', key: /^[a-f0-9]{24}$/.test(key) ? key : '',
      host: /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(salesforce|force)\.com$/i.test(host) ? host : '',
      su: /^\/servlet\/servlet\.su\?oid=[A-Za-z0-9]{15,18}&suorgadminid=005[A-Za-z0-9]{12,15}&/.test(su) ? su : ''
    };
    return info.org || info.user ? info : null;
  } catch (_) { return null; }
}
async function armLogoutGuardIfSignInTab(tab) {
  try {
    const url = tab.url || tab.pendingUrl || '';
    if (!SIGNIN_PAGE.test(url)) return;
    const info = windowInfoFrom(url);
    if (info) {
      // Start (or keep) the Login As watch for this launch: login-as-helper.js
      // counts page loads after it to spot a failed or looping Login As.
      const launch = url.split('#')[0];
      const { sfsmSu } = await chrome.storage.local.get('sfsmSu');
      const next = { sfsmWindow: info };
      if (sfsmSu?.launch !== launch) next.sfsmSu = { launch, at: Date.now(), loads: 0, retried: false };
      await chrome.storage.local.set(next);
    }
    const { sfsmIsolated } = await chrome.storage.local.get('sfsmIsolated');
    if (sfsmIsolated) return;
    await chrome.storage.local.set({ sfsmIsolated: true });
    chrome.runtime.sendNativeMessage(NATIVE_HOST, {
      action: 'log',
      entry: { type: 'info', level: 'info', message: 'Logout guard armed in an isolated window' }
    }, () => { void chrome.runtime.lastError; });
  } catch (_) {}
}
async function scanSignInTabs() {
  try { for (const tab of await chrome.tabs.query({})) await armLogoutGuardIfSignInTab(tab); } catch (_) {}
}
chrome.tabs.onCreated.addListener(armLogoutGuardIfSignInTab);
scanSignInTabs();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sfsmIsolated) applyLogoutGuard();
});

chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.url || info.status) armLogoutGuardIfSignInTab(tab);
});
console.log('SFSM background started', chrome.runtime.getManifest().version);

chrome.runtime.onInstalled.addListener(() => {
  scanSignInTabs();
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  scanSignInTabs();
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Fingerprint of everything that can trigger Edge's "permissions increased"
// re-approval. The isolated profile key includes it, so a permission change gets
// a fresh profile instead of an existing one that silently disables the extension.
async function permissionsKey() {
  const m = chrome.runtime.getManifest();
  const data = JSON.stringify([
    [...(m.permissions || [])].sort(),
    [...(m.host_permissions || [])].sort(),
    (m.content_scripts || []).flatMap(c => c.matches || []).sort()
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return [...new Uint8Array(digest)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- Field details on record pages (field-details.js) ---------- */
// Runs with the session of the window the page is in, so in a Login As window
// the answers are that user's own: describe only lists fields they can read.
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const FIELD_CACHE = new Map();
const FIELD_CACHE_MS = 15 * 60 * 1000;

function pageApiOrigin(sender) {
  // Only the sending tab's own address decides which org is asked.
  const origin = sender?.tab ? apiOriginForTab(sender.tab) : null;
  if (!origin || !isSalesforceApiOrigin(origin)) throw new Error('This page is not a Salesforce org page.');
  return origin;
}

function fieldSummary(f) {
  const picklist = (f.picklistValues || []).filter(v => v.active !== false);
  return {
    name: f.name,
    label: f.label,
    type: f.type,
    length: f.length || 0,
    precision: f.precision || 0,
    scale: f.scale || 0,
    digits: f.digits || 0,
    required: f.nillable === false && f.createable === true && f.defaultedOnCreate !== true,
    editable: f.updateable === true,
    createable: f.createable === true,
    custom: f.custom === true,
    unique: f.unique === true,
    externalId: f.externalId === true,
    calculated: f.calculated === true,
    autoNumber: f.autoNumber === true,
    formula: f.calculatedFormula ? String(f.calculatedFormula).slice(0, 2000) : '',
    helpText: f.inlineHelpText ? String(f.inlineHelpText).slice(0, 1000) : '',
    referenceTo: (f.referenceTo || []).slice(0, 10),
    relationshipName: f.relationshipName || '',
    controllerName: f.controllerName || '',
    defaultValue: f.defaultValueFormula ? String(f.defaultValueFormula).slice(0, 300) : '',
    picklist: picklist.slice(0, 60).map(v => ({ label: v.label, value: v.value, isDefault: v.defaultValue === true })),
    picklistMore: Math.max(0, picklist.length - 60)
  };
}

async function currentUser(origin, sid) {
  const key = `${origin}|me|${sid.slice(-12)}`;
  const hit = FIELD_CACHE.get(key);
  if (hit && Date.now() - hit.at < FIELD_CACHE_MS) return hit.value;
  let value = null;
  try {
    const me = await apiRequest(origin, sid, 'chatter/users/me');
    const u = me.user || me;
    if (/^005[A-Za-z0-9]{12,15}$/.test(u.id || '')) value = { id: u.id, name: u.name || u.displayName || '' };
  } catch (_) {}
  FIELD_CACHE.set(key, { at: Date.now(), value });
  return value;
}

async function fieldInfo(sender, object) {
  if (!NAME_RE.test(object || '')) throw new Error('Unknown object.');
  const origin = pageApiOrigin(sender);
  const sid = await getSid(origin);
  const key = `${origin}|${object}|${sid.slice(-12)}`;
  const hit = FIELD_CACHE.get(key);
  if (hit && Date.now() - hit.at < FIELD_CACHE_MS) return hit.value;
  const [describe, me, store] = await Promise.all([
    apiRequest(origin, sid, `sobjects/${object}/describe`),
    currentUser(origin, sid),
    chrome.storage.local.get('sfsmWindow')
  ]);
  const value = {
    ok: true,
    object: describe.name,
    label: describe.label,
    user: me,
    loginAs: !!store.sfsmWindow,
    fields: (describe.fields || []).map(fieldSummary)
  };
  FIELD_CACHE.set(key, { at: Date.now(), value });
  return value;
}

// Which profile or permission sets give this user access to one field. A
// regular user may not be allowed to read permission records; then we say so.
async function fieldGrants(sender, object, field) {
  if (!NAME_RE.test(object || '') || !NAME_RE.test(field || '')) throw new Error('Unknown field.');
  const origin = pageApiOrigin(sender);
  const sid = await getSid(origin);
  const me = await currentUser(origin, sid);
  if (!me) return { ok: false, error: 'Salesforce did not say who is signed in here.' };
  const where = `SobjectType = '${object}' AND Field = '${object}.${field}' AND ParentId IN (SELECT PermissionSetId FROM PermissionSetAssignment WHERE AssigneeId = '${me.id}')`;
  const base = 'SELECT PermissionsRead, PermissionsEdit, Parent.Label, Parent.IsOwnedByProfile, Parent.Profile.Name';
  let rows;
  try {
    rows = (await query(origin, sid, `${base}, Parent.Type, Parent.PermissionSetGroup.MasterLabel FROM FieldPermissions WHERE ${where}`)).records || [];
  } catch (_) {
    try {
      rows = (await query(origin, sid, `${base} FROM FieldPermissions WHERE ${where}`)).records || [];
    } catch (error) {
      return { ok: false, error: `Salesforce didn't let ${me.name || 'this user'} look up permissions (${error.message}).` };
    }
  }
  const grants = rows.map(r => {
    const p = r.Parent || {};
    const kind = p.IsOwnedByProfile ? 'Profile' : (p.Type === 'Group' ? 'Permission set group' : 'Permission set');
    const name = p.IsOwnedByProfile ? (p.Profile?.Name || p.Label) : (p.PermissionSetGroup?.MasterLabel || p.Label);
    return { kind, name: String(name || '').slice(0, 120), read: !!r.PermissionsRead, edit: !!r.PermissionsEdit };
  }).filter(g => g.read || g.edit);
  return { ok: true, user: me, grants };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'SFSM_DISCOVER_TABS') {
    discoverTabs()
      .then(sendResponse)
      .catch(error => sendResponse({ error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_USER_SITES') {
    userSites(String(message.apiOrigin || ''), String(message.userId || ''))
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_FIND_PERSONA') {
    findPersona(String(message.apiOrigin || ''), message.persona)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_RECORD_ACCESS') {
    recordAccess(String(message.apiOrigin || ''), String(message.userId || ''), String(message.recordId || ''), String(message.object || ''))
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_COMPARE_USERS') {
    compareUsers(String(message.apiOrigin || ''), String(message.a || ''), String(message.b || ''))
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_QUERY_USERS') {
    queryUsers(String(message.apiOrigin || ''), message.search, message.filters, !!message.facets)
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_FIELD_INFO' || message.type === 'SFSM_FIELD_GRANTS') {
    const work = message.type === 'SFSM_FIELD_INFO'
      ? fieldInfo(sender, String(message.object || ''))
      : fieldGrants(sender, String(message.object || ''), String(message.field || ''));
    work.then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_LOGIN_AS_RUN') {
    const tabId = sender.tab?.id;
    if (tabId == null) { sendResponse({ error: 'No source tab.' }); return false; }
    runLoginAs(tabId)
      .then(sendResponse)
      .catch(error => sendResponse({ error: error.message || String(error) }));
    return true;
  }

  if (message.type === 'SFSM_RECONNECT_REQUEST') {
    // From an isolated window whose session ended (login-as-helper.js).
    chrome.storage.local.get('sfsmWindow').then(({ sfsmWindow }) => {
      if (!sfsmWindow?.key) { sendResponse({ ok: false, error: 'This window was not opened by SF Session Manager.' }); return; }
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { action: 'reconnect_request', profileKey: sfsmWindow.key }, response => {
        const lastError = chrome.runtime.lastError;
        sendResponse(lastError ? { ok: false, error: lastError.message } : (response || { ok: false, error: 'Native host returned no response.' }));
      });
    }).catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (['SFSM_LOG', 'SFSM_ACTIVITY', 'SFSM_ACTIVITY_CLEAR', 'SFSM_RECONNECTS', 'SFSM_RECONNECT_CLEAR'].includes(message.type)) {
    const payload = message.type === 'SFSM_LOG' ? { action: 'log', entry: message.entry }
      : message.type === 'SFSM_ACTIVITY' ? { action: 'activity', limit: message.limit }
      : message.type === 'SFSM_RECONNECTS' ? { action: 'reconnect_list' }
      : message.type === 'SFSM_RECONNECT_CLEAR' ? { action: 'reconnect_clear', profileKey: String(message.profileKey || '') }
      : { action: 'clear_activity' };
    chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, response => {
      const lastError = chrome.runtime.lastError;
      sendResponse(lastError ? { ok: false, error: lastError.message } : (response || { ok: false, error: 'Native host returned no response.' }));
    });
    return true;
  }

  if (message.type === 'SFSM_LAUNCH') {
    (async () => {
      const payload = { ...message.payload, extensionId: chrome.runtime.id, permissionsKey: await permissionsKey() };
      // Hand the admin session to the new isolated profile so it skips the login page.
      try { payload.sid = await getSid(String(payload.orgOrigin || '')); } catch (_) { delete payload.sid; }
      chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, response => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          sendResponse({ ok: false, error: lastError.message });
          return;
        }
        sendResponse(response || { ok: false, error: 'Native host returned no response.' });
      });
    })();
    return true;
  }
  return false;
});
