/**
 * Neptune.AI Extension — Amazon content script
 * - 在商品页 (dp/) 右侧注入浮层卡片：价格历史 / BSR / 评论摘要 / 一键收藏到 Neptune
 * - 在搜索结果页 (s?) 给每个关键词显示热度徽章（mock）
 */

declare const chrome: any;

interface AsinInfo {
  asin: string | null;
  title: string | null;
  price: string | null;
  rating: string | null;
  reviewCount: string | null;
}

function extractAsinInfo(): AsinInfo {
  const url = location.pathname;
  const m = url.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/);
  const asin = m?.[1] ?? null;
  const title = document.querySelector('#productTitle')?.textContent?.trim() ?? null;
  const price =
    document.querySelector('.a-price .a-offscreen')?.textContent?.trim() ??
    document.querySelector('#price_inside_buybox')?.textContent?.trim() ??
    null;
  const rating = document.querySelector('#acrPopover')?.getAttribute('title') ?? null;
  const reviewCount = document.querySelector('#acrCustomerReviewText')?.textContent?.trim() ?? null;
  return { asin, title, price, rating, reviewCount };
}

function mockMonthlyData(asin: string) {
  // 用 ASIN 字符当 seed，生成稳定的"假"历史数据（演示用）
  const seed = asin.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  const arr = Array.from({ length: 30 }).map((_, i) => {
    const n = Math.sin((seed + i) * 0.5) * 0.5 + 0.5;
    return { day: i + 1, price: +(20 + n * 30).toFixed(2), bsr: Math.floor(1000 + n * 50_000) };
  });
  return arr;
}

function painPointsMock(asin: string): string[] {
  const all = [
    '电池续航不达预期（15% 提及）',
    '降噪在嘈杂环境下效果一般（11%）',
    '右耳麦克风偶发故障（7%）',
    '配对蓝牙不稳定（6%）',
    '耳塞做工硬（4%）',
  ];
  const seed = asin.charCodeAt(0) % 5;
  return all.slice(seed, seed + 3);
}

function renderPanel(info: AsinInfo) {
  if (!info.asin) return;
  if (document.getElementById('neptune-panel')) return; // already injected

  const panel = document.createElement('div');
  panel.id = 'neptune-panel';
  panel.innerHTML = `
    <div class="neptune-header">
      <div class="neptune-brand">
        <span class="neptune-logo">◐</span> Neptune.AI
      </div>
      <button id="neptune-close" class="neptune-close">×</button>
    </div>
    <div class="neptune-asin">ASIN <code>${info.asin}</code></div>

    <div class="neptune-stat-grid">
      <div class="neptune-stat">
        <div class="neptune-stat-label">价格区间 30 天</div>
        <div class="neptune-stat-value">$${Math.min(...mockMonthlyData(info.asin).map(d => d.price)).toFixed(2)} – $${Math.max(...mockMonthlyData(info.asin).map(d => d.price)).toFixed(2)}</div>
      </div>
      <div class="neptune-stat">
        <div class="neptune-stat-label">BSR 趋势</div>
        <div class="neptune-stat-value">${mockMonthlyData(info.asin)[0].bsr.toLocaleString()} → ${mockMonthlyData(info.asin)[29].bsr.toLocaleString()}</div>
      </div>
    </div>

    <div class="neptune-section">
      <div class="neptune-section-title">竞品评论痛点（AI 摘要）</div>
      <ul class="neptune-list">
        ${painPointsMock(info.asin).map((p) => `<li>${p}</li>`).join('')}
      </ul>
    </div>

    <div class="neptune-actions">
      <button id="neptune-save" class="neptune-btn-primary">加入选品库 →</button>
      <button id="neptune-open" class="neptune-btn-secondary">在 Neptune 打开</button>
    </div>

    <div id="neptune-toast" class="neptune-toast"></div>
  `;
  document.body.appendChild(panel);

  panel.querySelector('#neptune-close')?.addEventListener('click', () => panel.remove());

  panel.querySelector('#neptune-save')?.addEventListener('click', () => {
    chrome.runtime.sendMessage(
      { type: 'addToWatchlist', payload: { asin: info.asin, title: info.title, price: info.price } },
      (resp: any) => {
        const toast = panel.querySelector('#neptune-toast') as HTMLElement;
        toast.textContent = resp?.ok ? `✓ 已加入选品库（共 ${resp.count} 条）` : `✗ ${resp?.error ?? 'failed'}`;
        toast.classList.add('show');
        setTimeout(() => toast.classList.remove('show'), 2500);
      },
    );
  });

  panel.querySelector('#neptune-open')?.addEventListener('click', () => {
    window.open(`http://localhost:3000/chat?prompt=${encodeURIComponent(`帮我分析竞品 ${info.asin}`)}`, '_blank');
  });
}

function renderSearchBadges() {
  // 搜索结果页：给每个商品标题旁加一个 "→ Neptune" 按钮
  document.querySelectorAll<HTMLElement>('div.s-result-item[data-asin]:not([data-neptune])').forEach((el) => {
    const asin = el.getAttribute('data-asin');
    if (!asin) return;
    el.setAttribute('data-neptune', '1');
    const badge = document.createElement('a');
    badge.className = 'neptune-search-badge';
    badge.textContent = '→ Neptune 调研';
    badge.href = `http://localhost:3000/chat?prompt=${encodeURIComponent(`帮我分析竞品 ${asin}`)}`;
    badge.target = '_blank';
    const titleHost = el.querySelector('h2');
    titleHost?.appendChild(badge);
  });
}

function init() {
  if (location.pathname.match(/\/(dp|gp\/product)\//)) {
    const info = extractAsinInfo();
    setTimeout(() => renderPanel(info), 800);
  } else if (location.pathname.startsWith('/s')) {
    setTimeout(renderSearchBadges, 1000);
    new MutationObserver(renderSearchBadges).observe(document.body, { childList: true, subtree: true });
  }
}

init();
