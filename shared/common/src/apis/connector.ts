import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { ConnectionListResponse, ConnectorInfo, ConnectorListResponse, CreateConnectorBody, UpdateConnectorBody } from "../dtos/connector";

//-- The company's connectors (the owner manages them; members see them).
@Register()
export class ConnectorApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async list() {
        return await this.http.get<ConnectorListResponse>("/connector", {}, { noCache: true });
    }

    async create(body: CreateConnectorBody) {
        return await this.http.post<ConnectorInfo>("/connector", body);
    }

    async update(id: string, body: UpdateConnectorBody) {
        return await this.http.put<ConnectorInfo>(`/connector/${id}`, body);
    }

    async remove(id: string) {
        return await this.http.delete<ConnectorInfo>(`/connector/${id}`);
    }

    async connections(id: string) {
        return await this.http.get<ConnectionListResponse>(`/connector/${id}/connections`, {}, { noCache: true });
    }
}
