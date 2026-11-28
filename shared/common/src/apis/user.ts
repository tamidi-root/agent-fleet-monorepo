import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { GetCurrentUserResponse, UpdateCurrentUserBody, UserInfo } from "../dtos/user";

@Register()
export class UserApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async getCurrentUser() {
        return await this.http.get<GetCurrentUserResponse>("/user/current", {}, { noCache: true });
    }

    async updateCurrentUser(body: UpdateCurrentUserBody) {
        return await this.http.put<UserInfo>("/user/current", body);
    }
}
