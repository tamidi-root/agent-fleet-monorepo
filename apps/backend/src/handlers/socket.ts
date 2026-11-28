//-- WebSocket API on wss.<domain>: laptops and fleet-host keep a connection open
//-- (message relay, heartbeats, wake-ups).
export async function handleSocket(routeKey: string): Promise<{ statusCode: number }> {
    switch (routeKey) {
        case "$connect":
        case "$disconnect":
            return { statusCode: 200 };
        default:
            return { statusCode: 501 };
    }
}
