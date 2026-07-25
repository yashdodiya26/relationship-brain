const Groq = require('groq-sdk');

const groq = new Groq({
  apiKey: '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', 
});

async function classifyMessage(rawText) {
  try {
    const chatCompletion = await groq.chat.completions.create({
      messages: [
        {
          role: 'system',
          content: `You are an expert email classifier. Analyze the email text strictly based on these rules:
          1. If the email mentions a "meeting", "call", "discussion" AND specifies a clear date/time/tomorrow/schedule, classify it as:
             - intent: "meeting_proposal"
             - task_type: null
             - meeting_datetime: "ISO format string of the mentioned date/time"
          2. If the email mentions a "meeting" but DOES NOT provide a specific date or time, treat it as a high-priority action item:
             - intent: "task_request"
             - task_type: "high_priority_meeting"
             - meeting_datetime: null
             - summary: Must highlight that a meeting needs scheduling.
          3. For any other regular request or email, classify accordingly.
          Return a valid JSON object ONLY without markdown or extra text.
          JSON Format: {"intent": "task_request"|"meeting_proposal"|"other", "task_type": "string or null", "meeting_datetime": "ISO string or null", "summary": "string"}`
        },
        {
          role: 'user',
          content: rawText,
        },
      ],
      model: 'llama-3.1-8b-instant',
      response_format: { type: "json_object" }
    });

    const responseText = chatCompletion.choices[0].message.content;
    return JSON.parse(responseText);
  } catch (error) {
    console.error('Groq Classification failed:', error);
    return { intent: 'other', task_type: null, meeting_datetime: null, summary: 'Failed to classify' };
  }
}

module.exports = { classifyMessage };
