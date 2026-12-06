import { getText, Tlt } from "@clairejs/react";

import { useChatUnread } from "../helpers/chat-unread";

//-- The red count of an agent's unread messages, on the corner of a Message button (the button is position:relative).
//-- Screen readers hear it as "N unread".
export function UnreadBadge({ agentId }: { agentId: string }) {
    const count = useChatUnread(agentId);
    if (!count) return null;
    return (
        <span className="unread-badge" role="status" aria-label={getText(<Tlt id="team.chat.unread" data={{ count: String(count) }} />)}>
            {count > 9 ? "9+" : count}
        </span>
    );
}
