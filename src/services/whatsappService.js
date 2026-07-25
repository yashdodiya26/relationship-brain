const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

let sock = null;

async function connectToWhatsApp() {
    const authDir = path.join(__dirname, '../../auth_info_baileys');
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    sock = makeWASocket({
        auth: state,
        printQRInTerminal: true,
        browser: ["Relationship Brain", "Chrome", "10.15.7"]
    });

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        
        if (qr) {
            console.log('Scan this QR code with your WhatsApp:');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            console.log('Connection closed. Reason/Error code:', statusCode);

            if (statusCode !== DisconnectReason.loggedOut) {
                console.log('Reconnecting to WhatsApp...');
                setTimeout(() => {
                    connectToWhatsApp();
                }, 3000);
            } else {
                console.log('WhatsApp logged out. Please delete auth_info_baileys and rescan QR.');
            }
        } else if (connection === 'open') {
            console.log('WhatsApp connection opened successfully!');
        }
    });

    sock.ev.on('creds.update', saveCreds);

    // Incoming & Outgoing messages listener (Sare messages save honge)
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type === 'notify') {
            for (const msg of messages) {
                if (msg.message) {
                    const sender = msg.key.remoteJid; 
                    const isFromMe = msg.key.fromMe;
                    const pushName = msg.pushName || (isFromMe ? 'You' : sender.replace('@s.whatsapp.net', '').replace('@lid', ''));
                    const text = msg.message.conversation || msg.message.extendedTextMessage?.text;
                    
                    if (text) {
                        console.log(`${isFromMe ? 'Outgoing' : 'Incoming'} message for ${sender}: ${text}`);
                        
                        try {
                            let clientId = null;
                            const cleanPhone = sender.replace('@s.whatsapp.net', '').replace('@lid', '');
                            
                            // Check if client exists in database
                            let clientRes = await pool.query(
                                "SELECT id FROM clients WHERE phone LIKE $1 LIMIT 1", 
                                [`%${cleanPhone}%`]
                            );
                            
                            if (clientRes.rows.length > 0) {
                                clientId = clientRes.rows[0].id;
                            } else if (!isFromMe) {
                                // Automatically add new client if incoming and not present
                                const newClient = await pool.query(
                                    "INSERT INTO clients (name, phone, created_at) VALUES ($1, $2, NOW()) RETURNING id",
                                    [pushName, cleanPhone]
                                );
                                clientId = newClient.rows[0].id;
                            }

                            // Save both Incoming and Outgoing messages to database
                            await pool.query(
                                `INSERT INTO messages (sender_email, raw_text, subject, channel, direction, message_ts, client_id) 
                                 VALUES ($1, $2, $3, $4, $5, NOW(), $6)`,
                                [
                                    sender, 
                                    text, 
                                    isFromMe ? 'Outgoing WhatsApp' : pushName, 
                                    'whatsapp', 
                                    isFromMe ? 'outgoing' : 'incoming', 
                                    clientId
                                ]
                            );
                            console.log(`Saved ${isFromMe ? 'outgoing' : 'incoming'} message to database.`);
                        } catch (dbErr) {
                            console.error('Failed to save message to DB:', dbErr.message);
                        }
                    }
                }
            }
        }
    });
}

async function sendWhatsAppMessage(phone, text) {
    if (!sock) {
        throw new Error("WhatsApp socket is not initialized yet. Please wait a moment and try again.");
    }
    let formattedPhone = phone.replace(/\D/g, '');
    if (!formattedPhone.includes('@')) {
        formattedPhone = `${formattedPhone}@s.whatsapp.net`;
    }

    console.log(`Sending message to ${formattedPhone}...`);
    const result = await sock.sendMessage(formattedPhone, { text });
    return result;
}

// Start connection on load
connectToWhatsApp();

module.exports = { connectToWhatsApp, sendWhatsAppMessage };

