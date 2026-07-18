require('dotenv').config();
const fs = require('fs');
const readline = require('readline');
const { getOAuthClient, SCOPES, TOKEN_PATH } = require('./authClient');

const oAuth2Client = getOAuthClient();

const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline', // needed to get a refresh_token
    scope: SCOPES,
    prompt: 'consent',
});

console.log('\nAuthorize this app by visiting this URL:\n');
console.log(authUrl);
console.log('\nAfter approving, Google will redirect you to your GOOGLE_REDIRECT_URI with a ?code=... in the URL.');
console.log('Copy just that code value and paste it below.\n');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('Enter the code from that page here: ', async (code) => {
    rl.close();
    try {
        const { tokens } = await oAuth2Client.getToken(code.trim());
        fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2));
        console.log(`\nToken saved to ${TOKEN_PATH}. You're set — run "npm run sync" next.`);
    } catch (err) {
        console.error('Error retrieving access token:', err.message);
    }
});
