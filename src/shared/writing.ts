/** 只拦截没有主题信息的符号、数字和泛指指令；短主题照常交给模型。 */
export function needsWritingTopic(idea:string){return !/[\p{L}]/u.test(idea)||/^(?:写|写一段|写点什么|随便写|帮我写|写文章)[。！!？?\s]*$/.test(idea.trim());}
/** 保守识别明确要求用户补充主题的澄清回复，避免将其采纳为正文。 */
export function isWritingClarification(text:string){return text.trim()==='再补一句你想写的主题'||/^(?:请|再|需要|能否|可以|你想|您想|无法|抱歉|为了)/.test(text.trim())&&/(?:补充|提供|明确|告诉我|说明|什么|无法判断).{0,30}(?:主题|写作|内容|意图)|(?:主题|写作意图).{0,20}(?:不明确|不清楚|补充)/s.test(text);}
