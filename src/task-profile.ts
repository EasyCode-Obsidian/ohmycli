import { webIntent } from './web/policy.js';

export type TaskProfile = 'dialogue' | 'reading' | 'workspace';

export const documentPath = /\.(?:md|markdown|txt|csv|tsv)$/i;
export const tablePath = /\.(?:csv|tsv)$/i;
const readableSource = /^\.(?:[cm]?[jt]sx?|py|java|go|rs|cs|rb|kt|cpp|c|h)$/i;
const lightweightTools = new Set(['askUserQuestion', 'tools_discover', 'tools_enable', 'file_read', 'file_search', 'directory_list', 'artifact_read', 'memory_search', 'history_read', 'git_status', 'git_diff', 'web_search', 'web_open']);

export function isLightweight(profile: TaskProfile | undefined, tools: string[] | undefined): boolean {
  return (profile === 'dialogue' || profile === 'reading') && !!tools?.every(name => lightweightTools.has(name));
}

const operations = /写入|保存到|保存为|另存|生成文件|创建文件|修改文件|覆盖|执行|命令|运行|部署|调试|修复|重构|代码|仓库|源码|目录|工作区|\b(?:git|repo|workspace|command|shell|run|execute|save|overwrite|edit|fix|refactor|implement|debug|install|deploy|tests?)\b/i;
const readAction = /阅读|读取|比较|对比|分析|提取|总结|核对|查找|筛选|统计|汇总|合计|计算|整理|审阅|通读|概括|概述|\b(?:read|compare|analy[sz]e|extract|summari[sz]e|check|find|filter|total|sum|count|compute|calculate|review)\b/i;
const namedReading = /根据|基于|从|翻译|解释|全文|逐项|摘要|\b(?:summary|translate|explain|using|from)\b/i;

export const currentFolder = /(?:当前|本|这个)(?:文件夹|目录)|\b(?:current|this) (?:folder|directory)\b/i;

export function folderDocuments(query: string) {
  if (query.length > 512 || !currentFolder.test(query) || !readAction.test(query)) return;
  if (/[\r\n/\\]|不(?:要|许|能|得|用|含|包括|需要)|无需|禁止|别读|仅限|排除|忽略|跳过|只读|只看|子目录|子文件夹|递归|\b(?:not|never|only|except|exclude|excluding|skip|ignore|without|recursiv\w*|subfolders?|subdirectories|don't)\b/i.test(query)) return;
  if (/如何|怎么|示例|假设|翻译|改写|写一|脚本|这句话|[“”「」`"]|\b(?:how|example|script|hypothetical|rewrite|translate|explain)\b/i.test(query)) return;
  if (/文件名|文档名|名称|清单|元数据|文件大小|修改时间|\b(?:file ?names?|names of|list|metadata|file sizes?)\b/i.test(query)) return;
  if (operations.test(query.replace(/目录/g, ''))) return;
  const extensions = query.match(/\.[a-z][\w-]*\b/gi) ?? [];
  if (extensions.length > 1 || extensions.length && !documentPath.test(extensions[0]!)) return;
  const extension = extensions[0]?.slice(1).toLowerCase();
  const all = /(?:所有|全部|全体)(?:的)?\s*(?:\*?\.(?:txt|md|markdown|csv|tsv)\s*)?(?:文本文件|文件|文档|资料|记录|表格)|\ball (?:\*?\.(?:txt|md|markdown|csv|tsv) )?(?:text files|files|documents|tables|records)\b/i.test(query);
  const identifiers = new Set(query.match(/\b[A-Za-z]{2,12}[-_]\d{2,12}\b/g));
  const identifier = identifiers.size === 1 ? [...identifiers][0] : undefined;
  if (!all && !(identifier && /(?:几|多|各|这|所有|全部)(?:个|份|张|条)?.{0,8}(?:记录|文件|文档|资料|表格)|\b(?:files|documents|records|tables)\b/i.test(query))) return;
  const allFiles = !extension && /(?:所有|全部|全体)(?:的)?\s*文件(?!夹)|\ball files\b/i.test(query);
  return { extension, identifier: all ? undefined : identifier, allFiles };
}
const dialogue = /^(?:你好|您好|谢谢|早上好|晚上好|为什么|什么是|如何|怎样|怎么|请问|hi\b|hello\b|what (?:is|are)\b|why\b|how (?:does|do|can)\b)|翻译|改写|润色|扩写|缩写|写一|起草|拟一|文案|头脑风暴|讲个故事|解释一下|用.{0,8}解释|只输出正文|(?:总结|分析|提取|根据|整理)(?:以下|下面|这段)|\b(?:translate|rewrite|draft|brainstorm|paraphrase|proofread|summari[sz]e (?:this|the following)|write (?:an? |me ))\b/i;
const webArtifact = /网页|页面|网站|落地页|\b(?:html5?|svg|web\s*page|website|landing page)\b/i;
const documentArtifact = /幻灯片|演示文稿|电子表格|工作簿|\b(?:pdf|docx?|xlsx?|pptx?|excel|powerpoint|spreadsheet|slide deck)\b/i;
const createArtifact = /制作|创建|生成|绘制|画一|做一|做个|做成|帮我做|帮我画|写一|写个|设计|搭建|内嵌|嵌入|导出|转为|转成|\b(?:build|create|make|draw|render|write|design|embed|export|convert)\b/i;
const inlineOnly = /(?:只|仅)(?:需要|要|在聊天中|在对话中)?(?:输出|返回|贴出?|给我?|展示)?(?:示例|代码|源码|文本|正文)|(?:不要|不用|禁止|无需)(?:创建|生成|写入?|保存到?|修改)(?:任何)?文件|\b(?:code only|inline only|no files?|(?:do not|don't) (?:write|save|create) (?:any )?files?)\b/i;
const explainArtifact = /^(?:请(?:问)?)?(?:如何|怎么|怎样|为什么|解释|讲解|教我|翻译|what\b|how\b|explain\b|translate\b)/i;
const prose = /(?:起草|写|生成|制作).{0,14}(?:文案|文章|教程|说明书|介绍信)|\b(?:write|draft) (?:an? |some )?(?:copy|article|tutorial|introduction|bio|description)\b/i;

export function requestedArtifact(query: string): 'web' | 'document' | undefined {
  const kind = webArtifact.test(query) ? 'web' : documentArtifact.test(query) ? 'document' : undefined;
  return kind && createArtifact.test(query) && !explainArtifact.test(query) && !inlineOnly.test(query) && !prose.test(query) ? kind : undefined;
}

export function taskProfile(text: string, fallback: TaskProfile = 'workspace'): TaskProfile {
  const query = text.trim();
  const paths = query.match(/\.[a-z][a-z0-9_-]{0,15}\b/gi) ?? [];
  if (requestedArtifact(query)) return 'workspace';
  if (folderDocuments(query)) return 'reading';
  if (!paths.length && (webArtifact.test(query) || documentArtifact.test(query)) && (inlineOnly.test(query) || explainArtifact.test(query))) return 'dialogue';
  if (/(?:查看|看看?|检查|浏览|扫描|分析|了解)(?:一下)?(?:当前|这个|本地|我的)?(?:项目|工程)|\b(?:inspect|review|explore) (?:this |the )?project\b/i.test(query)) return 'workspace';
  if (paths.length && paths.every(path => readableSource.test(path)) && /^(?:请)?(?:解释|阅读|解读|explain\b|read\b)/i.test(query)) {
    const action = query.replace(/(?:不要|禁止)(?:执行|运行)(?:或|和|及)修改/g, '');
    if (!operations.test(action) && !/修改|编辑|实现|更新|删除|添加|改成|写入|创建|\b(?:change|update|edit|add|delete|implement|create)\b/i.test(action)) return 'reading';
  }
  if (operations.test(query)) return 'workspace';
  const intent = webIntent(query);
  if (intent && intent !== 'off' && !paths.some(path => readableSource.test(path) || documentPath.test(path))) return 'dialogue';
  if (paths.length) return paths.every(path => documentPath.test(path)) && (readAction.test(query) || namedReading.test(query)) ? 'reading' : 'workspace';
  if (/文件|附件|资料库|\b(?:code|files?|folder|directory|attachments?)\b|[\\/]|\b[a-z]+_[a-z]+\b/i.test(query)) return 'workspace';
  if (/更新|修改|定位|排查|测试|\b(?:update|modify|change|investigate|verify|trace)\b/i.test(query)) return 'workspace';
  return dialogue.test(query) ? 'dialogue' : fallback;
}
