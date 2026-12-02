# 百度划词右键翻译

一个适用于 Tampermonkey 的划词翻译脚本。选中文字后右键点击“翻译选中文字”，即可在当前网页旁显示译文。

## 功能

- 百度通用翻译 API、百度大模型文本翻译 API，自动识别原文语言，可译为简体中文或英语。
- 百度大模型文档翻译 API：文件上传、报价、单语／双语文档、进度查询与译文下载。
- 百度大模型接口支持 APPID＋密钥签名和 APPID＋API Key 两种鉴权；文本和文档分别使用各自官方协议。
- 特殊字体选区先做 Unicode NFKC 规范化，例如 `𝙨𝙚𝙣𝙨` 按 `sens` 发送；结果面板仍显示原始选区。
- AI 服务预设：OpenAI、DeepSeek、OpenRouter、SiliconFlow、Ollama、Anthropic Claude、Google Gemini，以及自定义兼容服务。
- 请求格式：OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages、Gemini `generateContent`。
- 从服务端获取模型列表，也可手动填写模型名。
- 可选思考程度和自定义提示词；默认提示词会识别源语言并翻译为选定目标语言。
- 配置面板与翻译结果适配浏览器浅色/深色偏好。
- 翻译结果框出现在鼠标指针旁边：水平方向优先放右侧、放不下翻到左侧并夹紧在视口内；垂直方向以指针为界向上或向下单向锚定，面板高度受剩余空间限制，内容再多也只朝远离指针的方向生长，不会溢出屏幕。设置与文档面板仍固定在右上角。
- 右键菜单可直接复制选中文字；结果面板支持复制译文，快捷菜单可开关，`Shift` + 右键保留浏览器原菜单。

## 安装

1. 安装 Tampermonkey 浏览器扩展。
2. 在 Tampermonkey 中新建脚本，将 [`baidu-selection-translator.user.js`](./baidu-selection-translator.user.js) 的内容粘贴并保存。
3. 打开网页，在 Tampermonkey 脚本菜单中选择“划词翻译设置”。
4. 选择翻译服务。其他 AI 服务填写 API 基础地址、API Key 和模型；百度通用翻译填写配对的 APPID 与密钥，百度大模型文本翻译填写 APPID，并选择密钥签名或翻译开放平台 API Key 鉴权。
5. 选中文字并右键，选择“翻译选中文字”。

模型列表按钮会请求当前服务的模型目录。若某服务不提供模型目录，或模型没有出现在列表里，可直接输入模型名。

## 百度大模型文本翻译

1. 在百度翻译开放平台完成认证并开通“大模型文本翻译 API”。
2. 打开油猴菜单“划词翻译设置”，翻译引擎选择“百度大模型文本翻译”。
3. 填写 17 位 APPID。鉴权可选择 APPID＋开发者密钥，或 APPID＋翻译开放平台 API Key；后者在该平台的“API Key 管理”中创建。
4. 选择简体中文或英语，可选填翻译指令，例如“使用学术风格翻译”。指令支持 `{{target}}`，展开后最多 500 字符。
5. 保存后照常划词右键翻译，无需填写其他 AI 服务的模型名或获取模型列表。

脚本请求官方 `/ait/api/aiTextTranslate`，显式指定 `model_type: "llm"`，源语言为 `auto`。单次上限 6000 字符。签名模式使用原始待翻译文本的 MD5 签名；API Key 模式使用 Bearer 请求头。原有通用翻译与其他 AI 引擎仍可选用。

## 百度大模型文档翻译

1. 在百度翻译开放平台另行开通“大模型文档翻译 API”。
2. 打开油猴菜单“百度大模型文档翻译”。首次使用会引导填写共享的百度 APPID 与鉴权配置；此入口不会改变已有划词翻译引擎。
3. 选择本地文件、原文语言（默认自动检测）和目标语言。可选择输出格式、单语／双语段落对照、图片翻译及可选指令。文档指令展开后须少于 1000 字符。
4. 点击“上传并获取报价”。完整文件此时发送至百度；面板显示解析字符数、预扣费金额和剩余免费字符量。
5. 核对报价，点击“开始翻译”提交计费任务。脚本显式设置 `input.modelType: "llm"`，复用报价文件编号，不再重复上传文件内容。
6. 翻译完成后点击“下载译文”，打开百度返回的文件链接。实际扣费以百度账户记录为准。

支持输入 `doc`、`docx`、`xls`、`xlsx`、`ppt`、`pptx`、`pdf`、`html`、`htm`、`xml`、`txt`。Word／PDF 可输出 DOCX 或 PDF；旧版 Office 文档默认输出相应新版格式，HTML／HTM 输出 HTML。脚本不在本地解析或改写 Office／PDF 文件。

官方将 `input.content` 描述为“文档文件的 base64 编码，上限 50M”，未进一步说明编码前后及进制。脚本保守限制编码后最多 **50,000,000 个 Base64 字符**，对应原文件最多约 **37.5 MB**。所有文件按原始二进制编码，保持原文件字节内容。开启图片翻译后，图片文字也会计入报价。

小文件每 1 秒查询一次，超过 1 MiB 的文件每 10 秒查询一次。报价文件编号有效 3 小时；过期后需重新报价。关闭面板、按 Escape 或点击“停止查询”会停止本页请求和轮询；已提交的云端翻译任务会继续处理。

脚本在油猴存储中保存最近一次任务编号。重新打开文档面板后点击“查询任务”即可继续，也可粘贴百度控制台中的任务编号；查询不会重新提交翻译。提交请求若超时或断网，先到百度任务控制台核对，避免重复计费。下载使用官方返回的文件 URL，具体可用期由百度决定。

文档接口与文本接口的签名规则不同：文档使用 `X-Appid`、秒级 `X-Timestamp` 和 `Base64(HMAC-SHA256(密钥, APPID + 时间戳 + 原始 JSON 请求体))`；API Key 模式使用 `X-Appid` 加 Bearer 请求头。签名在 HTTPS 页优先使用 Web Crypto，在普通 HTTP 页使用脚本内置实现。

官方接入文档：[大模型文本翻译](https://fanyi-api.baidu.com/product/133)、[大模型文档翻译](https://fanyi-api.baidu.com/product/153)。请使用**百度翻译开放平台**的凭证，这里的 API 不使用智能云 OAuth access_token。

## 常见服务地址

| 服务 | 默认基础地址 | 默认请求格式 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | Responses |
| DeepSeek | `https://api.deepseek.com` | Chat Completions |
| OpenRouter | `https://openrouter.ai/api/v1` | Chat Completions |
| SiliconFlow | `https://api.siliconflow.cn/v1` | Chat Completions |
| Ollama | `http://localhost:11434/v1` | Chat Completions |
| Anthropic Claude | `https://api.anthropic.com/v1` | Messages |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `generateContent` |

可在设置中修改基础地址和请求格式。远程服务建议使用 HTTPS；脚本仅允许 HTTP 用于本机 Ollama 地址。

## 密钥与权限

- API Key 通过油猴的 `GM_setValue` 保存到脚本本地存储，不包含在仓库源码中。不要把真实密钥提交到仓库。
- 翻译请求只会在用户触发翻译后发送；被选中的文字会发送到当前配置的翻译服务。
- 脚本通过 `GM_xmlhttpRequest` 访问所选 API。`@connect *` 用于兼容用户自定义的服务地址；安装或更新时，油猴可能会显示跨域请求权限提示。
- `Shift` + 右键可绕过脚本菜单并打开浏览器原生右键菜单。

## 本地测试

需要 Node.js。项目不依赖第三方 npm 包。

```sh
node --check baidu-selection-translator.user.js
node baidu-selection-translator.test.cjs
```
