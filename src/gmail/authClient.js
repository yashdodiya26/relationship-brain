require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');

const TOKEN_PATH = path.join(__dirname, '..', '..', 'token.json');

// Scopes: send/modify Gmail + manage Calendar events
const SCOPES = [
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/calendar.events',
];

function getOAuthClient() {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
    return new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI);
}

function loadSavedToken(oAuth2Client) {
    if (!fs.existsSync(TOKEN_PATH)) {
        throw new Error(
            `No token.json found. Run "npm run auth:gmail" first to authorize this app.`
        );
    }
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    oAuth2Client.setCredentials(token);
    return oAuth2Client;
}

function getAuthedClient() {
    const oAuth2Client = getOAuthClient();
    return loadSavedToken(oAuth2Client);
}

module.exports = { getOAuthClient, loadSavedToken, getAuthedClient, SCOPES, TOKEN_PATH };
