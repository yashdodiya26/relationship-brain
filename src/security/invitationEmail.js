// Branded invitation content only. The caller must create and validate a single-use
// invitation for the intended recipient before delivery. This module never sends email
// and must not be used while enrollment is disabled.
'use strict';

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[ch]));
const ROLES = Object.freeze({admin:'Admin',manager:'Manager',employee:'Employee'});

function buildInvitationEmail({email,workspaceName,role,acceptUrl,expiresAt,publicBaseUrl}) {
    const recipient = String(email || '').trim().toLowerCase();
    if (recipient.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error('Invalid recipient');
    if (!Object.hasOwn(ROLES,role)) throw new Error('Invalid invitation role');
    const workspace = String(workspaceName || '').trim();
    if (!workspace || workspace.length > 120 || /[\r\n]/.test(workspace)) throw new Error('Invalid workspace name');
    const base = new URL(publicBaseUrl);
    const link = new URL(acceptUrl);
    if (base.protocol !== 'https:' || link.protocol !== 'https:' || link.origin !== base.origin ||
        link.username || link.password || base.username || base.password) throw new Error('Invalid invitation link');
    const date = new Date(expiresAt);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) throw new Error('Invitation expired');
    const expiry = date.toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'long',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}) + ' IST';
    const title = ROLES[role];
    const scope = role === 'admin' ? 'Workspace administration and customer records, according to administrator permissions.' : 'Only the clients and records assigned to you by your administrator.';
    const url = link.href;
    const subject = 'You’re invited to ' + workspace + ' | Relationship Brain';
    const text = [
        'Relationship Brain', '', 'Your team is waiting for you.',
        'You have been invited to join ' + workspace + ' as ' + title + '.',
        'Invited email: ' + recipient, 'Access: ' + scope, '',
        'Accept your invitation: ' + url, '',
        'This personal invitation expires on ' + expiry + '. Sign in or set up your account using the invited email address.',
        'If you were not expecting this invitation, you can ignore this email. Please do not forward the link.'
    ].join('\n');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f4ef;color:#202d26;font-family:Arial,Helvetica,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">You have been invited to ${escapeHtml(workspace)} on Relationship Brain.</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f5f4ef;"><tr><td align="center" style="padding:34px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#ffffff;border:1px solid #e0e3da;border-radius:16px;overflow:hidden;">
<tr><td style="padding:26px 28px;background:#ffffff;border-bottom:1px solid #e0e3da;">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="width:40px;height:40px;background:#23664d;color:#fff;font-size:17px;font-weight:bold;text-align:center;border-radius:11px;">rb</td><td style="padding-left:12px;"><div style="font-size:17px;font-weight:bold;color:#18392a;">Relationship Brain</div><div style="font-size:11px;color:#66736b;margin-top:4px;">Business memory workspace</div></td></tr></table>
</td></tr>
<tr><td style="padding:31px 28px 28px;">
<div style="font-size:12px;color:#23664d;font-weight:bold;letter-spacing:1px;text-transform:uppercase;">Workspace invitation</div>
<h1 style="font-family:Georgia,'Times New Roman',serif;font-size:32px;line-height:1.15;color:#18392a;font-weight:normal;margin:13px 0 16px;">Your team is waiting for you.</h1>
<p style="font-size:15px;line-height:1.65;color:#53685b;margin:0 0 22px;">You've been invited to join <strong style="color:#202d26;">${escapeHtml(workspace)}</strong> on Relationship Brain. Keep customer conversations, follow-ups and relationship history together in one place.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7f2;border:1px solid #e0e3da;border-radius:10px;"><tr><td style="padding:16px 18px;">
<div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:#66736b;">Your invited role</div><div style="font-size:20px;font-weight:bold;color:#23664d;margin:5px 0 8px;">${escapeHtml(title)}</div>
<div style="font-size:13px;color:#53685b;line-height:1.5;">${escapeHtml(scope)}</div>
<div style="border-top:1px solid #e0e3da;margin-top:14px;padding-top:11px;font-size:12px;color:#53685b;word-break:break-word;">Invited email: <strong>${escapeHtml(recipient)}</strong></div></td></tr></table>
<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 17px;"><tr><td bgcolor="#23664d" style="border-radius:8px;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:15px 25px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;">Accept invitation &rarr;</a></td></tr></table>
<p style="font-size:12px;line-height:1.6;color:#66736b;margin:0;">This personal invitation expires on <strong>${escapeHtml(expiry)}</strong>. Set up or sign in using the email address above.</p>
<p style="font-size:11px;line-height:1.5;color:#66736b;word-break:break-all;margin:14px 0 0;">If the button does not work, copy this link:<br><a href="${escapeHtml(url)}" style="color:#23664d;">${escapeHtml(url)}</a></p>
</td></tr>
<tr><td style="background:#f6f7f3;border-top:1px solid #e0e3da;padding:20px 28px;color:#66736b;font-size:11px;line-height:1.6;">This invitation was requested by your workspace administrator. If you were not expecting it, you can ignore this message. Please do not forward the invitation link.</td></tr>
</table></td></tr></table></body></html>`;
    return {to:recipient,subject,html,text};
}

module.exports = {buildInvitationEmail};
