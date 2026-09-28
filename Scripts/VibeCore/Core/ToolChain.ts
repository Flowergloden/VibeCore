import { ChatMessage } from './Chat';

/**
 * 把消息序列按"工具链组"分组为不可拆分的单元：
 * 普通消息自成单元；携带 toolCalls 的 assistant 消息与其后连续的 tool 消息合为一个单元。
 * 压缩/裁剪以单元为最小粒度，保证丢弃边界不会留下悬空的 tool 响应或缺失应答的 toolCalls。
 */
export function groupToolChains(messages: ChatMessage[]): ChatMessage[][] {
    const units: ChatMessage[][] = [];
    let i = 0;
    while (i < messages.length) {
        const m = messages[i];
        if (m.role === 'assistant' && m.toolCalls !== undefined && m.toolCalls.length > 0) {
            const unit: ChatMessage[] = [m];
            i += 1;
            while (i < messages.length && messages[i].role === 'tool') {
                unit.push(messages[i]);
                i += 1;
            }
            units.push(unit);
        } else {
            units.push([m]);
            i += 1;
        }
    }
    return units;
}
