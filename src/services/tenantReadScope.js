'use strict';

const {canUseTenantRole}=require('../security/workspaceAccess');

// Read features must match the server-authenticated async request scope exactly.
// A caller-supplied workspace is not sufficient, even within the same tenant.
function hasTenantReadScope(pool,workspace){
    if(!canUseTenantRole(workspace)||typeof pool?.currentWorkspace!=='function')return false;
    const current=pool.currentWorkspace();
    return canUseTenantRole(current)&&current.id===workspace.id&&current.role===workspace.role&&
        (current.legacy===true)===(workspace.legacy===true);
}
module.exports={hasTenantReadScope};
