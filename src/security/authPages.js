'use strict';

const crypto=require('node:crypto');
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const STYLE=`
:root{color-scheme:light;--bg:#f4f4ee;--white:#fff;--ink:#162b23;--muted:#647269;--edge:#dde4dc;--accent:#245f49;--accent-hover:#194834;--error:#9a3028;--error-bg:#fff3ef}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;min-height:100vh}
.shell{min-height:100vh;display:grid;grid-template-columns:minmax(250px, .78fr) minmax(360px,1.22fr)}
.brand-panel{background:#153b30;color:#e9f1e7;display:flex;flex-direction:column;justify-content:space-between;padding:clamp(28px,5vw,70px);position:relative;overflow:hidden}
.brand{display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none;width:fit-content}.brand-mark{background:#e7eddb;color:#23513c;border-radius:12px;width:40px;height:40px;display:grid;place-items:center;font-size:19px;font-weight:750;letter-spacing:-.06em}
.brand-name{display:block;font-weight:650;letter-spacing:-.025em;font-size:16px}.brand-sub{display:block;font-size:11px;color:#b6c9be;margin-top:2px}
.brand-story{max-width:390px;padding:75px 0;position:relative;z-index:1}.brand-story h2{font:400 clamp(36px,4vw,58px)/1.09 Georgia,"Times New Roman",serif;margin:0 0 22px;letter-spacing:-.04em}.brand-story p{max-width:330px;color:#b9d1c0;line-height:1.7;margin:0;font-size:15px}.brand-foot{font-size:12px;color:#b9d1c0}
.brand-panel:after{content:"";position:absolute;right:-150px;bottom:-170px;width:330px;height:330px;border:1px solid #457961;border-radius:50%;box-shadow:0 0 0 38px #1d4839,0 0 0 39px #37614e,0 0 0 76px #1d4839,0 0 0 77px #37614e;pointer-events:none}
.main{min-width:0;display:grid;place-items:center;padding:clamp(22px,5vw,64px)}.form-card{width:min(100%,440px);background:var(--white);border:1px solid var(--edge);padding:clamp(24px,4vw,36px);border-radius:17px;box-shadow:0 12px 48px #183e2910}
.eyebrow{margin:0 0 8px;color:var(--accent);font-size:12px;font-weight:650}.form-card h1{font:400 clamp(30px,4vw,38px)/1.15 Georgia,"Times New Roman",serif;letter-spacing:-.035em;margin:0 0 10px;color:#1c392c}.intro{color:var(--muted);font-size:14px;line-height:1.6;margin:0 0 24px}
fieldset{padding:0;margin:0;border:0;min-width:0}.field{display:block;margin:0 0 15px}.field label{font-size:13px;font-weight:650;display:block;margin-bottom:6px}.field input{display:block;width:100%;font:inherit;color:var(--ink);border:1px solid #cbd7cd;border-radius:9px;background:#fff;min-height:46px;padding:11px 12px;transition:border-color .15s,box-shadow .15s}
.field input::placeholder{color:#89958d}.hint{font-size:12px;color:var(--muted);margin:5px 0 0}.action{display:flex;align-items:center;justify-content:center;width:100%;min-height:46px;font:650 14px/1.3 system-ui,-apple-system,sans-serif;padding:11px 15px;border:1px solid transparent;border-radius:9px;text-decoration:none;background:var(--accent);color:white;margin-top:8px;cursor:pointer}
.action:hover{background:var(--accent-hover)}.action:disabled{opacity:.6;cursor:not-allowed}.secondary{background:white;color:var(--accent);border-color:#cbd7cd}.secondary:hover{background:#edf4ee}.text-link{color:var(--accent);font-weight:650;text-underline-offset:3px}.form-links{font-size:13px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin:4px 0 12px}.footnote{font-size:13px;color:var(--muted);margin:20px 0 0;line-height:1.55}.footnote+.footnote{margin-top:10px}
.divider{height:1px;background:var(--edge);margin:22px 0 15px}.alert{padding:12px 14px;margin:0 0 18px;background:var(--error-bg);border:1px solid #e9c5bc;border-radius:8px;font-size:13px;color:var(--error);line-height:1.5}.notice{background:#edf4ed;border:1px solid #d4e2d4;color:#2c5c42;border-radius:9px;padding:13px 14px;font-size:13px;line-height:1.6}.notice p{margin:0}.detail{font-size:14px;line-height:1.65;color:var(--muted)}.detail p{margin:0 0 13px}
[hidden]{display:none!important}a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #277051;outline-offset:3px}input:focus{border-color:#277051;box-shadow:0 0 0 3px #27705118}#status{overflow-wrap:anywhere}
@media(max-width:760px){.shell{grid-template-columns:1fr;display:block}.brand-panel{padding:22px 24px}.brand-story,.brand-foot,.brand-panel:after{display:none}.main{padding:26px 16px}.form-card{padding:23px}.brand-mark{width:34px;height:34px;font-size:17px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const CONFIRM_SCRIPT=`(()=>{
    const params=new URLSearchParams(location.hash.slice(1));
    let token=params.get('access_token');
    const type=params.get('type');
    history.replaceState(null,'',location.pathname);
    const status=document.getElementById('status');
    if(!token||!['signup','email'].includes(type)||!(/^[A-Za-z0-9._-]{1,8192}$/).test(token)){
        token=null;status.textContent='This verification link is invalid or expired. Use the original verification email, or contact your administrator.';return;
    }
    status.textContent='Verifying your email and preparing your company workspace…';
    (async()=>{
        try{
            const response=await fetch('/onboard/confirm',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:'{}'});
            if(!response.ok)throw Error('Verification failed');
            const result=await response.json();
            if(result?.ok!==true)throw Error('Workspace setup not confirmed');
            status.textContent='Verification complete. You can sign in.';
            location.replace('/employee/login?registered=1');
        }catch(_){status.textContent='Could not complete verification. Use the original verification email, or contact your administrator.';}
        finally{token=null;}
    })();
})();`;

const field=(label,name,type,opts={})=>{
    const id=opts.id||name;
    return `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${name}" type="${type}" autocomplete="${opts.autocomplete||'off'}"${opts.value!==undefined?` value="${escapeHtml(opts.value)}"`:''}${opts.min?` minlength="${opts.min}"`:''}${opts.max?` maxlength="${opts.max}"`:''}${opts.placeholder?` placeholder="${escapeHtml(opts.placeholder)}"`:''}${opts.hint?` aria-describedby="${id}-hint"`:''} required>${opts.hint?`<p class="hint" id="${id}-hint">${opts.hint}</p>`:''}</div>`;
};
const passwordHint='Use at least 12 characters (up to 72 UTF-8 bytes).';
const signInLink='<a class="text-link" href="/employee/login">Sign in</a>';
const retrySetup='<a class="text-link" href="/onboard">Continue company setup</a>';
const action=(text,href)=>`<a class="action secondary" href="${href}">${text}</a>`;
const allowedActions=new Set(['/login','/employee/login','/register','/onboard','/employee/forgot-password']);
const getPage=(page,options)=>{
    const o=options||{};
    const email=field('Email address','email','email',{autocomplete:'username',placeholder:'you@company.com',max:254,value:o.email});
    const current=field('Password','password','password',{autocomplete:'current-password',max:128});
    const company=field('Company name','company','text',{autocomplete:'organization',max:120,placeholder:'Your company',value:o.company});
    const fresh=field('Password','password','password',{autocomplete:'new-password',min:12,max:72,hint:passwordHint});
    switch(page){
        case 'login':
            return {title:'Sign in',description:'Access your Relationship Brain workspace.',body:`
            ${o.registered?'<div class="notice"><p>Sign in using your verified email and password.</p></div>':''}
            <form method="post" action="/employee/login">${email}${current}<div class="form-links"><a class="text-link" href="/employee/forgot-password">Forgot password?</a></div><button class="action" type="submit">Sign in</button></form>
            ${(o.registrationEnabled||o.showRegistration)?'<div class="divider"></div><p class="footnote">New to Relationship Brain?</p>'+action('Create your account','/register'):'<p class="footnote">New company registration is currently unavailable.</p>'}
            ${(o.setupEnabled??o.registrationEnabled)?'<p class="footnote">Already verified your email? '+retrySetup+'.</p>':''}
            <p class="footnote">Joining an existing company? Open the invitation link from your workspace owner.</p>
            ${o.legacyEnabled!==false?'<p class="footnote"><a class="text-link" href="/login?legacy=1">Existing dashboard access</a></p>':''}`};
        case 'legacy':
            return {title:'Existing dashboard access',description:'Enter the dashboard access password provided by your administrator.',body:`
            <form method="post" action="/login">${field('Dashboard password','password','password',{autocomplete:'current-password'})}<button class="action" type="submit">Sign in</button></form>
            ${o.employeeEnabled?'<div class="divider"></div><p class="footnote">Already have a workspace account? '+signInLink+'.</p>':''}
            ${(o.registrationEnabled||o.showRegistration)?action('Create your account','/register'):'<p class="footnote">New company registration is currently unavailable.</p>'}`};
        case 'registration-pending':
            return {title:'Create your workspace',description:'Set up your company account with email verification.',body:`
            <div class="notice"><p>New account registration is temporarily unavailable while email verification is being configured. Existing members can sign in now.</p></div>
            <fieldset disabled aria-label="Registration form preview">${company}${email}${fresh}<button class="action" type="button" disabled>Create account</button></fieldset>
            <p class="footnote">Already have an account? ${signInLink}.</p>`};
        case 'register':
            return {title:'Create your workspace',description:'Set up your company account. Verify your email before accessing your workspace.',body:`
            ${o.testRegistration?'<div class="notice"><p>Testing mode: verification is available only to the approved email address.</p></div>':''}
            <form method="post" action="/register">${company}${email}${fresh}<button class="action" type="submit">Create account</button></form>
            <p class="footnote">Already have an account? ${signInLink}.</p><p class="footnote">Verified but unable to sign in? ${retrySetup}.</p>`};
        case 'verify':
            return {title:'Check your email',description:'Email verification is required before your workspace can be activated.',body:`
            <div class="notice"><p>If your email is eligible, open the verification link in your inbox to finish setting up your company.</p></div>
            <p class="detail">If no email arrives, check your spam folder. If email verification is unavailable, contact your Relationship Brain administrator.</p>
            ${action('Continue company setup','/onboard')}<p class="footnote">${signInLink}</p>`};
        case 'onboard':
            return {title:'Finish company setup',description:'Already verified your email? Sign in with your verified account to finish creating your company.',body:`
            <form method="post" action="/onboard">${company}${email}${current}<button class="action" type="submit">Finish setup</button></form>
            <p class="footnote">Joining another company? Open the secure invitation link from its owner, or <a class="text-link" href="/onboard?join=1">enter your invitation code</a>.</p>
            <p class="footnote">${signInLink}${o.registrationEnabled?` · <a class="text-link" href="/register">Create an account</a>`:''}</p>`};
        case 'confirm':
            return {title:'Verifying your email',description:'We are checking your verification link before activating your workspace.',body:`
            <div class="notice"><p id="status" role="status" aria-live="polite">Open a valid verification link to continue.</p></div>
            <noscript><p class="detail">Enable JavaScript to verify the link, or finish setup with your verified email and password.</p></noscript>
            ${action('Continue company setup','/onboard')}<p class="footnote">${signInLink}</p>`,script:CONFIRM_SCRIPT};
        case 'forgot':
            return {title:'Reset your password',description:'Enter the email address associated with your workspace account.',body:`
            <form method="post" action="/employee/forgot-password">${email}<button class="action" type="submit">Send password reset email</button></form>
            <p class="footnote">For eligible accounts, you will receive a password setup or reset link.</p><p class="footnote">${signInLink}</p>`};
        case 'reset':
            return {title:'Set your password',description:'Choose a new password for your workspace account.',body:`
            <div class="notice"><p id="status" role="status" aria-live="polite">Open a valid password setup or reset email link to continue.</p></div><form id="reset" hidden>${field('New password','password','password',{id:'password',autocomplete:'new-password',min:12,max:72,hint:passwordHint})}${field('Confirm password','confirm','password',{id:'confirm',autocomplete:'new-password',min:12,max:72})}<button class="action" type="submit">Set password</button></form>
            <p class="footnote"><a class="text-link" href="/employee/forgot-password">Request a new link</a> · ${signInLink}</p>`};
        case 'message':
            return {title:o.title||'Account access',description:o.description||'Continue to your workspace.',body:`${o.body?'<p class="detail">'+escapeHtml(o.body)+'</p>':''}${action(o.actionLabel&&o.actionHref&&allowedActions.has(o.actionHref)?escapeHtml(o.actionLabel):'Back to sign in',o.actionHref&&allowedActions.has(o.actionHref)?o.actionHref:'/employee/login')}`};
        default:throw Error('Unknown authentication page');
    }
};
function renderAuthPage(page,options={},nonce=crypto.randomBytes(18).toString('base64')){
    const data=getPage(page,options);
    const title=escapeHtml(data.title);
    const error=options.error?`<div class="alert" role="alert">${escapeHtml(options.error)}</div>`:'';
    const script=page==='confirm'?data.script:page==='reset'?options.script:'';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | Relationship Brain</title><style nonce="${escapeHtml(nonce)}">${STYLE}</style></head><body><div class="shell">
<aside class="brand-panel"><a class="brand" href="/login"><span class="brand-mark" aria-hidden="true">rb</span><span><strong class="brand-name">Relationship Brain</strong><span class="brand-sub">Business memory</span></span></a><div class="brand-story"><h2>Every relationship, remembered.</h2><p>Find your customer conversations, commitments and context in one company workspace.</p></div><span class="brand-foot">Your company’s relationship history</span></aside>
<main class="main"><section class="form-card" aria-labelledby="page-title"><h1 id="page-title">${title}</h1><p class="intro">${escapeHtml(data.description)}</p>${error}${data.body}</section></main></div>${script?`<script nonce="${escapeHtml(nonce)}">${script}</script>`:''}</body></html>`;
}
function sendAuthPage(res,page,options={}){
    const nonce=crypto.randomBytes(18).toString('base64');
    res.setHeader('Content-Security-Policy',`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    res.setHeader('Cache-Control','no-store');
    if(options.status)res.status(options.status);
    return res.type('html').send(renderAuthPage(page,options,nonce));
}
module.exports={sendAuthPage,renderAuthPage};
