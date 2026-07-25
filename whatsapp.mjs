import "dotenv/config";
import { makeWASocket, useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import pkg from 'pg';
const { Pool } = pkg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

async function startWhatsAppBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
  
  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    
    if (qr) {
      console.log('Scan this QR code with your WhatsApp:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const shouldReconnect = (lastDisconnect?.error)?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Connection closed due to ', lastDisconnect?.error, ', reconnecting ', shouldReconnect);
      
      if (shouldReconnect) {
        startWhatsAppBot();
      }
    } else if (connection === 'open') {
      console.log('WhatsApp connected successfully!');
    }
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    // Clean sender identifier (fallback from LID to remoteJid, and remove suffixes)
    let rawSender = msg.key.participant || msg.key.remoteJid || "Unknown";
    let senderClean = rawSender.replace(/@s\.whatsapp\.net|@lid|@g\.us/g, "");
    
    // Agar pushName available hai toh usko bhi use kar sakte hain identifier ke taur par
    if (msg.pushName) {
      senderClean = `${msg.pushName} (${senderClean})`;
    }

    const text = msg.message.conversation || msg.message.extendedTextMessage?.text;

    if (text) {
      console.log(`New message from ${senderClean}: ${text}`);
      try {
        await pool.query(
          "INSERT INTO messages (sender_email, raw_text, subject, channel, direction, message_ts) VALUES ($1, $2, $3, $4, $5, NOW())",
          [senderClean, text, "WhatsApp Message", "whatsapp", "incoming"]
        );
        console.log("Saved to database successfully!");
      } catch (err) {
        console.error("Database save error:", err);
      }
    }
  });
}

startWhatsAppBot();
