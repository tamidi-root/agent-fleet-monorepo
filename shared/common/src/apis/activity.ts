import { AbstractHttpClient, stringifyQueries } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { ActivityFeed, type ActivityFeedQuery, AttentionActionBody, AttentionItem, AttentionList } from "../dtos/activity";
import type { SuccessResponse } from "../dtos/common";

@Register()
export class ActivityApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async listAttention() {
        return await this.http.get<AttentionList>("/activity/attention");
    }

    async markAttentionSeen() {
        return await this.http.post<SuccessResponse>("/activity/attention-seen", {});
    }

    async actOnAttention(id: string, body: AttentionActionBody) {
        return await this.http.post<AttentionItem>(`/activity/attention/${id}`, body);
    }

    async getFeed(query: ActivityFeedQuery) {
        //-- the backend JSON-parses each query value; empty filters are left out
        const filters = Object.fromEntries(Object.entries(query).filter(([, value]) => !!value));
        return await this.http.get<ActivityFeed>(`/activity/feed?${stringifyQueries(filters)}`);
    }
}
