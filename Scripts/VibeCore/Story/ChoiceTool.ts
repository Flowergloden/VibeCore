import { AgentTool } from '../Agent/types';
import { Choice, ChoiceGenerationInput, ChoiceGenerator, StoryConfig, StoryGenerationState, StoryInput } from './types';
import { choiceToolParameters, normalizeSentences, validateChoices, validateToolSentences } from './validation';

export const CHOICE_TOOL_NAME = 'generate_choices';

export interface ChoiceToolBundle {
    /** 始终注册进本轮 registry 的工具适配器。 */
    tool: AgentTool;
    /** 取走本轮成功产生并暂存的合法选项；未产生时为 null。 */
    takePendingChoices(): Choice[] | null;
}

/**
 * 创建 generate_choices 工具适配器。
 *
 * - 模型参数只允许 sentences 与非空 request；
 * - 故事信息、历史、玩家选择、本轮请求由调用方可信输入补齐；
 * - 首次参数校验通过、进入接口前即消耗本轮额度；接口抛错或结果非法均不恢复；
 * - 同一轮重复调用只返回错误，不再次执行接口。
 */
export function createChoiceTool(
    choiceGenerator: ChoiceGenerator,
    config: StoryConfig,
    input: StoryInput,
    turnRequest: string,
    state: StoryGenerationState,
): ChoiceToolBundle {
    let pending: Choice[] | null = null;

    const tool: AgentTool = {
        definition: {
            name: CHOICE_TOOL_NAME,
            description:
                '为当前已写好的剧情句子生成一组玩家选项。仅在剧情到达需要玩家决策的节点时调用；'
                + '每次剧情生成最多成功执行一次。',
            parameters: choiceToolParameters(),
        },
        execute: async (argsJson: string): Promise<string> => {
            let parsed: Record<string, unknown>;
            try {
                const decoded = JSON.parse(argsJson) as unknown;
                if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) {
                    return 'error: generate_choices arguments must be a JSON object';
                }
                parsed = decoded as Record<string, unknown>;
            } catch (err) {
                return `error: generate_choices arguments are not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
            }

            for (const key of Object.keys(parsed)) {
                if (key !== 'sentences' && key !== 'request') {
                    return `error: generate_choices does not accept extra property "${key}"`;
                }
            }

            const sentencesResult = validateToolSentences(parsed.sentences);
            if (!sentencesResult.ok) {
                return `error: ${sentencesResult.error}`;
            }
            const request = parsed.request;
            if (typeof request !== 'string' || request.trim() === '') {
                return 'error: request must be a non-empty string';
            }

            if (state.consumed) {
                return 'error: generate_choices has already executed once for this story generation';
            }
            state.consumed = true;

            const choiceInput: ChoiceGenerationInput = {
                story: config.story,
                history: input.history,
                playerChoice: input.playerChoice,
                turnRequest,
                sentences: sentencesResult.sentences,
                request,
            };

            let raw: readonly Choice[];
            try {
                raw = await choiceGenerator.generate(choiceInput);
            } catch (err) {
                return `error: choice generator failed: ${err instanceof Error ? err.message : String(err)}`;
            }

            const validated = validateChoices(raw);
            if (!validated.ok) {
                return `error: choice generator returned invalid choices: ${validated.error}`;
            }

            pending = validated.choices;
            state.boundSentences = normalizeSentences(sentencesResult.sentences);
            // 把绑定句子一并回喂，便于模型在最终输出与解析修复时复现同一有序正文。
            return JSON.stringify({ choices: pending, sentences: state.boundSentences });
        },
    };

    return {
        tool,
        takePendingChoices: () => pending,
    };
}

