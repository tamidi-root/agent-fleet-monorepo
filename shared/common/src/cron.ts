//-- An agent job's schedule (docs/agent-jobs-plan.md): five cron fields, minute hour day month weekday, in an IANA time
//-- zone. The platform only checks it; the agent's computer runs it (agent_runtime/jobs.py reads the same syntax).

const FIELDS = [
    { name: "minute", min: 0, max: 59 },
    { name: "hour", min: 0, max: 23 },
    { name: "day", min: 1, max: 31 },
    { name: "month", min: 1, max: 12, names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], from: 1 },
    { name: "weekday", min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], from: 0 },
] as const;

const valueOf = (text: string, field: (typeof FIELDS)[number]): number | undefined => {
    const named = "names" in field ? (field.names as readonly string[]).indexOf(text.toLowerCase()) : -1;
    if (named >= 0 && "from" in field) return named + field.from;
    if (!/^\d+$/.test(text)) return undefined;
    const value = Number(text);
    return value >= field.min && value <= field.max ? value : undefined;
};

//-- one field's parts: `*`, `5`, `1-5`, `*/15`, `1-30/2`, `mon-fri`, and lists of them
const fieldProblem = (text: string, field: (typeof FIELDS)[number]): string | undefined => {
    for (const part of text.split(",")) {
        const [range, step, ...rest] = part.split("/");
        if (rest.length || (step !== undefined && !/^[1-9]\d*$/.test(step))) return `the ${field.name} field has a bad step: ${part}`;
        if (range === "*") continue;
        const [from, to, ...more] = range.split("-");
        const start = valueOf(from, field);
        const end = to === undefined ? start : valueOf(to, field);
        if (more.length || start === undefined || end === undefined || end < start) return `the ${field.name} field has a bad value: ${part}`;
    }
    return undefined;
};

//-- What is wrong with a job's schedule, or nothing. It may fire at most once an hour (each run is a model turn on the
//-- company's key): the minute field is one number.
export const cronProblem = (cron: string): string | undefined => {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== FIELDS.length) return "a schedule has five fields: minute hour day month weekday";
    for (let at = 0; at < FIELDS.length; at++) {
        const problem = fieldProblem(fields[at], FIELDS[at]);
        if (problem) return problem;
    }
    if (!/^\d+$/.test(fields[0])) return "a job runs at most once an hour: give one minute (e.g. 0 9 * * 1-5)";
    return undefined;
};

export const isTimeZone = (zone: string): boolean => {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone });
        return true;
    } catch {
        return false;
    }
};
