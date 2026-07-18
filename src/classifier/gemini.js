require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-2.0-flash' });

const SYSTEM_PROMPT = `You are a classifier for a business relationship-management tool.
You will be given the text of one email or WhatsApp message from a client.
Classify it and extract structured data.

Respond with ONLY a raw JSON object, no markdown fences, no explanation, in exactly this shape:

{
  "intent": "task_request" | "meeting_proposal" | "general",
  "task_type": string | null,       // short snake_case label if intent is task_request, e.g. "send_coa", "send_quote", "send_invoice", "follow_up". null otherwise.
  "task_description": string | null, // one sentence describing what needs to be done, null if not a task
  "due_date": string | null,        // ISO date (YYYY-MM-DD) if a deadline is mentioned or implied, else null
  "meeting_datetime": string | null, // ISO 8601 datetime if intent is meeting_proposal, resolved against today's date, else null
  "summary": string                  // one short sentence summarizing the message
}

Rules:
- If the message mentions needing a document (COA, invoice, quote, sample, contract) sent to the client, classify as task_request.
- If the message proposes, confirms, or asks about a meeting/call, classify as meeting_proposal and resolve relative dates/times (e.g. "next Tuesday at 3pm") using today's date, provided below.
- If neither applies, classify as general with task_type and meeting_datetime both null.
- Never include commentary outside the JSON object.`;

/**
 * Classify a single message. Returns parsed JSON object matching the schema above.
 */
async function classifyMessage(text, referenceDate = new Date()) {
    const todayStr = referenceDate.toISOString().slice(0, 10);

    const prompt = `${SYSTEM_PROMPT}\n\nToday's date: ${todayStr}\n\nMessage text:\n"""\n${text}\n"""`;

    const result = await model.generateContent(prompt);
    const raw = result.response.text().trim();

    // Strip accidental markdown fences if the model adds them
    const cleaned = raw.replace(/^```json\s*|\s*```$/g, '').replace(/^```\s*|\s*```$/g, '');

    try {
        return JSON.parse(cleaned);
    } catch (err) {
        console.error('Failed to parse Gemini response as JSON:', cleaned);
        return {
            intent: 'general',
            task_type: null,
            task_description: null,
            due_date: null,
            meeting_datetime: null,
            summary: text.slice(0, 140),
        };
    }
}

module.exports = { classifyMessage };
