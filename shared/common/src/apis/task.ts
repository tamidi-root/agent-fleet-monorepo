import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { RuntimeTask, TaskDetailResponse, TaskFileUrl, TaskFileUrlBody, TaskListResponse } from "../dtos/agent-runtime";
import { GiveTaskBody, ReviewTaskBody } from "../dtos/task";

//-- Tasks in the console: an agent's tasks, one task with its hand-ins and reviews, giving and reviewing work.
@Register()
export class TaskApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async ofProject(projectId: string, tag?: string) {
        return await this.http.get<TaskListResponse>(`/project/${projectId}/tasks${tag ? `?${stringifyQueries({ tag })}` : ""}`, {}, { noCache: true });
    }

    async detail(id: string) {
        return await this.http.get<TaskDetailResponse>(`/task/${id}`, {}, { noCache: true });
    }

    async give(body: GiveTaskBody) {
        return await this.http.post<RuntimeTask>("/task", body);
    }

    //-- a short-lived link to a file a hand-in points to (encrypted; the key is inside the sealed hand-in)
    async fileUrl(id: string, body: TaskFileUrlBody) {
        return await this.http.post<TaskFileUrl>(`/task/${id}/file-url`, body);
    }

    async review(id: string, body: ReviewTaskBody) {
        return await this.http.post<RuntimeTask>(`/task/${id}/review`, body);
    }
}
