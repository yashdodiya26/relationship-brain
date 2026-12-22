// AES-256-GCM encryption for secrets stored in the DB (OAuth refresh tokens).
// Generate a key once:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
const crypto = require('crypto');

function getKey() {
    const key = Buffer.from(process.env.TOKEN_ENC_KEY || '', 'base64');
    if (key.length !== 32) {
        throw new Error('TOKEN_ENC_KEY must be a base64-encoded 32-byte key (see .env.example).');
    }
    return key;
}

function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
    const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

function decrypt(blob) {
    const [version, iv, tag, data] = String(blob).split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unsupported encrypted value format.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt };
