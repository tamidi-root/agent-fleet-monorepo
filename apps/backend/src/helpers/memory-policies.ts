//-- A tenant's own memory storage (design/memory-settings-plan.md): the role is built by the quick-create template
//-- in the cdk repo (lib/memory-connect-template.ts); its policy opens memory/${aws:PrincipalTag/agent-id}/ only.

//-- the session tag the backend sets to the agent's id; the policy only opens that agent's folder
export const AGENT_TAG = "agent-id";

export const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
export const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
export const KMS_KEY_ARN = /^arn:aws:kms:[a-z0-9-]+:\d{12}:key\/[\w-]{1,128}$/;
