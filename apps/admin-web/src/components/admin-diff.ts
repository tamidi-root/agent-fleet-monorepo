//-- Lines added and removed between two texts (longest common subsequence of lines).
export function lineDiff(before: string, after: string) {
    const a = before.split("\n");
    const b = after.split("\n");
    const row = new Array<number>(b.length + 1).fill(0);

    for (let i = 1; i <= a.length; i++) {
        let diagonal = 0;
        for (let j = 1; j <= b.length; j++) {
            const above = row[j];
            row[j] = a[i - 1] === b[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
            diagonal = above;
        }
    }

    const common = row[b.length];
    return { added: b.length - common, removed: a.length - common };
}
