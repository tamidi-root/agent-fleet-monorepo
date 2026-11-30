//-- Exact, tabular numbers (design system · Voice): $42.10, idle 14m.

export const formatCents = (cents?: number) => `$${((cents ?? 0) / 100).toFixed(2)}`;

export const percentOf = (part?: number, whole?: number) =>
    whole ? Math.min(100, Math.round(((part ?? 0) / whole) * 100)) : 0;

export const slugify = (value: string) =>
    value
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/đ/g, "d")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 64);

export const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const normalizeDomain = (value: string) => value.trim().toLowerCase().replace(/\.$/, "");

//-- "4m", "3h", "2d", "12 Oct": callers add their own words around it
export const formatAge = (timestamp?: number, now = Date.now()) => {
    if (!timestamp) {
        return "";
    }

    const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));

    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
    if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;

    return formatDate(timestamp);
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const formatDate = (timestamp?: number) => {
    if (!timestamp) {
        return "";
    }

    const date = new Date(timestamp);
    return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
};

export const formatMonth = (timestamp: number) => {
    const date = new Date(timestamp);
    return `${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
};

//-- 0 B, 512 B, 3.4 KB, 12 MB, 1.25 GB
export const formatBytes = (bytes?: number) => {
    const value = bytes ?? 0;
    const units = ["B", "KB", "MB", "GB", "TB"];
    const exponent = value > 0 ? Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024))) : 0;
    const scaled = value / 1024 ** exponent;
    const digits = exponent === 0 ? 0 : scaled < 10 ? 2 : scaled < 100 ? 1 : 0;
    return `${Number(scaled.toFixed(digits))} ${units[exponent]}`;
};
