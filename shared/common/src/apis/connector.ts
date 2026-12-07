import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { ConnectionListResponse, ConnectorInfo, ConnectorListResponse, ConnectorRequestInfo, CreateConnectorBody, CreateConnectorRequestBody, UpdateConnectorBody } from "../dtos/connector";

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

    //-- ask the secretary to register a sign-in client, exchange a sign-in code, or list a picker's items
    async request(id: string, body: CreateConnectorRequestBody) {
        return await this.http.post<ConnectorRequestInfo>(`/connector/${id}/requests`, body);
    }

    async getRequest(id: string, requestId: string) {
        return await this.http.get<ConnectorRequestInfo>(`/connector/${id}/requests/${requestId}`, {}, { noCache: true });
    }
}
