declare const chrome: any;

const $ = (id: string) => document.getElementById(id)!;
const status = $('status') as HTMLElement;
const status2 = $('status2') as HTMLElement;

async function refresh() {
  chrome.runtime.sendMessage({ type: 'whoami' }, (r: any) => {
    if (r?.ok) {
      $('login-section').style.display = 'none';
      $('user-section').style.display = 'block';
      ($('user-email') as HTMLElement).textContent = r.body.email ?? '已登录';
    } else {
      $('login-section').style.display = 'block';
      $('user-section').style.display = 'none';
    }
  });
}

$('btn-login').addEventListener('click', () => {
  const email = ($('email') as HTMLInputElement).value.trim();
  const password = ($('password') as HTMLInputElement).value;
  if (!email || !password) return;
  status.textContent = '登录中...';
  chrome.runtime.sendMessage({ type: 'login', payload: { email, password } }, (r: any) => {
    if (r?.ok) {
      status.textContent = '✓ 登录成功';
      status.className = 'status ok';
      refresh();
    } else {
      status.textContent = `✗ ${r?.body?.detail ?? r?.error ?? '失败'}`;
      status.className = 'status err';
    }
  });
});

$('btn-logout').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'logout' }, () => refresh());
});

$('btn-open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'http://localhost:3000/chat' });
});

refresh();
