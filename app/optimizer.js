// 自动 SEO/GEO 优化引擎：从文章正文提炼关键词、生成 SEO 标题/描述、GEO 描述
// 中文分词用 nodejieba，英文按单词，纯本地算法

let nodejieba = null;
try {
  nodejieba = require('nodejieba');
  // 行业词典：关务/跨境出海专业词，提升关键词提炼准确度
  for (const w of ['关务合规','出口报关','跨境电商','一般贸易','供应链','报关行','AEO认证','海关总署',
                   '宁波报关','海外市场','跨境贸易','数字化','出海','单证','溯源','通关便利',
                   '合规指南','贸易合规','报关代理','国际物流','关税','原产地','商检'])
    nodejieba.addWord(w);
} catch (e) { /* 降级 */ }

const STOP = new Set(['我们','你们','他们','这个','那个','就是','但是','如果','因为','所以','可以','需要','通过','以及','一个','一些','没有','进行','使用','提供','帮助','企业','公司','客户','产品','服务','时间','工作','什么','怎么','如何','为什么','并且','或者','还有','对于','关于','根据','目前','已经','可能','应该','这些','那些','之后','之前','其中','同时','例如','包括','主要','相关','不同','各种','多个','整个','这样','那样','这里','那里','有限公司','专业','我们','的','了','和','在','是','有','为','与','及','等','中','上','下','也','都','要','会','能','对','从','到','以','而','且','但','如','被','把','给','让','使','做','出','进','过','还','再','更','很','最','本','该','此','其','之','者','所']);

function extractKeywords(title, body, maxKw = 8) {
  const text = (title + ' ' + body).replace(/<[^>]+>/g, ' ');
  const freq = new Map();

  if (nodejieba) {
    // 中文：jieba 分词，取2字以上名词/动词
    const words = nodejieba.cut(text);
    for (const w of words) {
      if (w.length < 2 || STOP.has(w) || !/[\u4e00-\u9fa5]/.test(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 2);
    }
  } else {
    const cnSegs = text.split(/[^\u4e00-\u9fa5]+/).filter(s => s.length >= 2);
    for (const seg of cnSegs) {
      for (let len = 4; len >= 3; len--) {
        for (let i = 0; i <= seg.length - len; i++) {
          const w = seg.slice(i, i + len);
          if (!STOP.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
        }
      }
    }
  }

  // 英文单词
  for (const w of (text.match(/[a-zA-Z][a-zA-Z0-9]{2,}/g) || [])) {
    const lw = w.toLowerCase();
    if (!STOP.has(lw)) freq.set(lw, (freq.get(lw) || 0) + 2);
  }

  // 标题词加权
  const titleWords = nodejieba ? nodejieba.cut(title) : title.match(/[\u4e00-\u9fa5]{2,4}/g) || [];
  for (const w of titleWords) if (freq.has(w)) freq.set(w, freq.get(w) + 5);
  for (const w of (title.match(/[a-zA-Z][a-zA-Z0-9]{2,}/g) || []).map(x => x.toLowerCase()))
    if (freq.has(w)) freq.set(w, freq.get(w) + 5);

  let ranked = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
  const result = [];
  for (const w of ranked) {
    if (result.length >= maxKw) break;
    if (result.some(r => r.includes(w) || w.includes(r))) continue;
    result.push(w);
  }
  if (result.length < maxKw) for (const [w] of ranked) {
    if (result.length >= maxKw) break;
    if (w.length < 2 || STOP.has(w)) continue;  // 不补单字碎片
    if (!result.includes(w)) result.push(w);
  }
  return result;
}

function optimize(title, body, excerpt) {
  const cleanBody = (body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const keywords = extractKeywords(title, cleanBody);
  let seoTitle = title;
  if (seoTitle.length < 40) seoTitle = `${title} | 界外出海技术有限公司`;
  if (seoTitle.length > 60) seoTitle = title.slice(0, 55);
  let seoDesc = (excerpt || '').replace(/<[^>]+>/g, ' ').trim();
  if (seoDesc.length < 40) seoDesc = cleanBody.slice(0, 160);
  if (seoDesc.length > 160) seoDesc = seoDesc.slice(0, 157) + '...';
  const geoDesc = `${title}。${seoDesc} 关键词：${keywords.join('、')}。本文由界外出海技术有限公司发布，提供专业的企业出海服务与行业洞察。`;
  return {
    keywords: keywords.join(','),
    seo_title: seoTitle,
    seo_description: seoDesc,
    geo_description: geoDesc,
  };
}

module.exports = { optimize, extractKeywords };
