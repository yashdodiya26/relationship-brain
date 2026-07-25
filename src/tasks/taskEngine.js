const pool = require('../db/pool');

/**
 * Default lead time (days) for a task if the client didn't mention a deadline.
 */
const DEFAULT_DUE_DAYS = 2;

function defaultDueDate() {
    const d = new Date();
    d.setDate(d.getDate() + DEFAULT_DUE_DAYS);
    return d.toISOString().slice(0, 10);
}

async function createTaskFromClassification({ clientId, messageId, classification }) {
    const dueDate = classification.due_date || defaultDueDate();

    return pool.query(
        `INSERT INTO tasks (client_id, source_message_id, task_type, description, due_date)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [clientId, messageId, classification.task_type, classification.task_description || classification.summary, dueDate]
    );
}

async function getOverdueOrDueTasks() {
    return pool.query(
        `SELECT tasks.*, clients.name AS client_name, clients.email AS client_email
         FROM tasks
         JOIN clients ON clients.id = tasks.client_id
         WHERE tasks.status = 'pending' AND tasks.due_date <= CURRENT_DATE
         ORDER BY tasks.due_date ASC`
    );
}

async function markTaskDone(taskId) {
    return pool.query(
        `UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1`,
        [taskId]
    );
}

module.exports = { createTaskFromClassification, getOverdueOrDueTasks, markTaskDone };
