//-- IAM documents for a tenant's own memory storage (design/memory-settings-plan.md). The quick-create template
//-- in the cdk repo (lib/memory-connect-template.ts) builds the same role; keep them in step.

//-- the session tag the backend sets to the agent's id; the policy only opens that agent's folder
export const AGENT_TAG = "agent-id";

export const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
export const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
export const KMS_KEY_ARN = /^arn:aws:kms:[a-z0-9-]+:\d{12}:key\/[\w-]{1,128}$/;

export const trustPolicy = (brokerRoleArn: string, externalId: string) => ({
    Version: "2012-10-17",
    Statement: [
        {
            Sid: "AgentMemoryBroker",
            Effect: "Allow",
            Principal: { AWS: brokerRoleArn },
            Action: "sts:AssumeRole",
            Condition: { StringEquals: { "sts:ExternalId": externalId } },
        },
        {
            Sid: "AgentMemorySessionTags",
            Effect: "Allow",
            Principal: { AWS: brokerRoleArn },
            Action: "sts:TagSession",
        },
    ],
});

//-- each session reads and writes only memory/<its agent-id>/; nothing may be deleted
export const permissionsPolicy = (bucket: string, kmsKeyArn?: string) => ({
    Version: "2012-10-17",
    Statement: [
        {
            Sid: "OwnMemory",
            Effect: "Allow",
            Action: ["s3:GetObject", "s3:PutObject"],
            Resource: `arn:aws:s3:::${bucket}/memory/\${aws:PrincipalTag/${AGENT_TAG}}/*`,
        },
        {
            Sid: "ListOwnMemory",
            Effect: "Allow",
            Action: "s3:ListBucket",
            Resource: `arn:aws:s3:::${bucket}`,
            Condition: { StringLike: { "s3:prefix": `memory/\${aws:PrincipalTag/${AGENT_TAG}}/*` } },
        },
        {
            Sid: "CheckBucket",
            Effect: "Allow",
            Action: ["s3:GetBucketVersioning"],
            Resource: `arn:aws:s3:::${bucket}`,
        },
        ...(kmsKeyArn
            ? [
                  {
                      Sid: "MemoryKey",
                      Effect: "Allow",
                      Action: ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey"],
                      Resource: kmsKeyArn,
                  },
              ]
            : []),
    ],
});
