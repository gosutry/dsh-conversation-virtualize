// dsh-conversation-virtualize 宿主半：本插件没有任何服务端逻辑。
// 存在的唯一理由：cordis 需要一个可解析的插件入口（patch 里 insert 的那个 name）。
// 全部行为都在客户端半（client.js）：它只注入一条 CSS，不碰会话数据、不注册路由。
export const name = 'dsh-conversation-virtualize';

export function apply() {
  // 故意留空：宿主侧零副作用。
}
