'use strict';

// The current data pool selects rb_app_tenant, an organization-wide role.
// Staff cannot use it. Their separate database role requires a validated,
// non-revoked staff identity (rb.staff_id) and audited route authorization.
// Until that integration is complete, deny staff and unknown roles rather
// than silently granting access to every record in the organization.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canUseTenantRole(workspace) {
    return !!workspace && typeof workspace.id==='string' && UUID.test(workspace.id) &&
        (workspace.role==='owner'||workspace.role==='admin') &&
        (workspace.legacy!==true||workspace.role==='owner');
}

function requireTenantRole(workspace) {
    if(!canUseTenantRole(workspace)) {
        const error = new Error('Workspace role is not enabled for organization-wide access');
        error.code='WORKSPACE_ACCESS_DENIED';
        throw error;
    }
    return workspace;
}

function selectTenantMembership(rows) {
    if (!Array.isArray(rows)||rows.length!==1) return null;
    const workspace={...rows[0],legacy:false};
    return canUseTenantRole(workspace)?workspace:null;
}

module.exports={canUseTenantRole,requireTenantRole,selectTenantMembership};
