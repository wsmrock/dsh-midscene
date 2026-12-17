// 站点级回归基线：3 个稳定、匿名可访问的参照站点。
// 每个用例的 checks 是「必须全部通过」的门禁断言；record 形状的查询只做记录、不参与判定，
// 用于观察模型语义输出是否漂移（漂移不等于回归，人工复核）。
export const sites = [
  {
    name: 'example-com',
    url: 'https://example.com',
    checks: [
      // 注意：example.com 会按语言返回 IANA 多语言说明页，断言必须与语言无关
      { type: 'assert', prompt: '页面说明了该域名仅用于文档示例、无需许可' },
      { type: 'boolean', prompt: '页面文字里提到了「文档示例」或「documentation examples」', expect: true },
      { type: 'query', demand: '提取页面主标题文本' }
    ]
  },
  {
    name: 'iana-example-domains',
    url: 'https://www.iana.org/help/example-domains',
    checks: [
      { type: 'assert', prompt: '页面标题或正文提到了「Example Domains」' },
      { type: 'boolean', prompt: '页面解释了 example.com 这个域名是保留作为示例用途的', expect: true },
      { type: 'query', demand: '提取页面一级标题文本' }
    ]
  },
  {
    name: 'playwright-dev',
    url: 'https://playwright.dev/',
    checks: [
      { type: 'assert', prompt: '页面顶部显示了「Playwright」品牌名' },
      { type: 'boolean', prompt: '页面有「Docs」导航入口', expect: true },
      { type: 'query', demand: '提取页面主标题文本' }
    ]
  }
];
