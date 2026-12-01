import { AbstractHttpClient } from "@clairejs/client";
import { Register } from "@clairejs/core";

import { CompanySkillListResponse, SaveCompanySkillBody } from "../dtos/company-skill";

//-- Knowledge & Skills → Skills: the company's own skills.
@Register()
export class CompanySkillApi {
    constructor(private readonly http: AbstractHttpClient) {}

    async list() {
        return await this.http.get<CompanySkillListResponse>("/company-skills", {}, { noCache: true });
    }

    async create(body: SaveCompanySkillBody) {
        return await this.http.post<CompanySkillListResponse>("/company-skills", body);
    }

    async update(skillId: string, body: SaveCompanySkillBody) {
        return await this.http.put<CompanySkillListResponse>(`/company-skills/${encodeURIComponent(skillId)}`, body);
    }

    //-- out of the pickers and off the agents that have it
    async retire(skillId: string) {
        return await this.http.delete<CompanySkillListResponse>(`/company-skills/${encodeURIComponent(skillId)}`);
    }
}
