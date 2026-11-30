//-- ElasticMQ standing in for SQS during e2e (agent inboxes). Runs the container in the foreground and removes it when
//-- Playwright stops the web servers; a container left from an interrupted run is replaced.
import { spawn, spawnSync } from "node:child_process";

const NAME = "af-e2e-sqs";
spawnSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
const child = spawn("docker", ["run", "--rm", "--name", NAME, "-p", "9325:9324", "softwaremill/elasticmq-native"], { stdio: "inherit" });

const stop = () => {
    spawnSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
    process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.on("exit", (code) => process.exit(code ?? 0));
