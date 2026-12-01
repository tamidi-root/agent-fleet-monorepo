import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeTask, TaskDetailResponse, TaskListResponse } from "../dtos/agent-runtime";
import { GiveTaskBody, ReviewTaskBody } from "../dtos/task";

//-- Tasks in the console: an agent's tasks, one task with its hand-ins and reviews, giving and reviewing work.
@Register()
export class TaskApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async ofAgent(agentId: string) {
        return await this.http.get<TaskListResponse>(`/agent/${agentId}/tasks`, {}, { noCache: true });
    }

    async detail(id: string) {
        return await this.http.get<TaskDetailResponse>(`/task/${id}`, {}, { noCache: true });
    }

    async give(body: GiveTaskBody) {
        return await this.http.post<RuntimeTask>("/task", body);
    }

    async review(id: string, body: ReviewTaskBody) {
        return await this.http.post<RuntimeTask>(`/task/${id}/review`, body);
    }
}
