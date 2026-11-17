// 修复验证：直接在进程内调用工具，检查真实行为
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = 'D:\\备份\\O-yuan-Agent';
process.chdir(ROOT);

const config = require(path.join(ROOT, 'src/js/core/config'));
config.load();
const permissions = require(path.join(ROOT, 'src/js/core/permissions'));
permissions.computeEffective({});
console.log('权限等级:', permissions.effective, '| capabilities:', JSON.stringify(permissions.capabilities()));

const results = [];
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    (r) => { results.push({ name, ok: true, detail: r }); console.log('✓', name, r === undefined ? '' : '→', typeof r === 'string' ? r : JSON.stringify(r)); },
    (e) => { results.push({ name, ok: false, detail: e.message }); console.log('✗', name, '→', e.message); }
  );
}

(async () => {
  // 1. command：中文输出不乱码
  const commandTool = require(path.join(ROOT, 'src/js/tools/command'));
  await check('command 中文输出不乱码', async () => {
    const r = await commandTool.run('echo "中文输出测试ABC"');
    const s = String(r.stdout || '');
    if (!s.includes('中文输出测试ABC')) throw new Error('输出乱码或缺失: ' + JSON.stringify(s.slice(0, 120)));
    return s.trim().slice(0, 40);
  });

  // 2. git：参数数组执行，正常返回
  const { gitTools } = require(path.join(ROOT, 'src/js/tools/dev-tools'));
  await check('git 工具可正常执行', async () => {
    const r = gitTools.status(ROOT);
    if (!r.ok) throw new Error('git status 失败: ' + r.error);
    if (!r.output.includes('main')) throw new Error('未识别到分支: ' + r.output.slice(0, 100));
    return r.output.split('\n')[0];
  });

  // 3. git：注入尝试被执行策略挡住（参数数组不会执行额外命令）
  await check('git 参数注入不执行额外命令', async () => {
    const r = gitTools.checkout(ROOT, 'main; whoami');
    // 无论成功失败，都不应产生 whoami 的输出（用户名）
    const blob = JSON.stringify(r);
    if (/\\[a-z]+\\|[a-z]+/i.test(blob) && /Users|Administrator|HiteVision/i.test(blob)) {
      throw new Error('疑似执行了额外命令: ' + blob.slice(0, 200));
    }
    return r.ok ? '命令被 git 自身拒绝（正确）' : '已拒绝: ' + String(r.error).slice(0, 60);
  });

  // 4. editFile：$& 不被当模板展开
  const filesystem = require(path.join(ROOT, 'src/js/tools/filesystem'));
  await check('editFile 的 $& 不被模板展开', async () => {
    const f = path.join(ROOT, 'tests', '.tmp-edit.txt');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'PLACEHOLDER_X', 'utf8');
    const r = await filesystem.editFile(f, 'PLACEHOLDER_X', 'literal $& $1 $` end');
    if (!r.ok) throw new Error('替换失败: ' + r.error);
    const after = fs.readFileSync(f, 'utf8');
    fs.unlinkSync(f);
    if (after !== 'literal $& $1 $` end') throw new Error('内容被篡改: ' + JSON.stringify(after));
    return '保持字面值';
  });

  // 5. 持久化 shell：changeDir 不再 ReferenceError
  const shell = require(path.join(ROOT, 'src/js/tools/persistent-shell'));
  await check('shell 创建会话 + 切目录', async () => {
    const st = await shell.execute('echo shell-ready', { sessionId: 'smoke' });
    if (!st.ok || !String(st.stdout).includes('shell-ready')) throw new Error('基础命令失败: ' + JSON.stringify(st).slice(0, 200));
    const cd = await shell.changeDir(ROOT, 'smoke');
    if (!cd.ok) throw new Error('切目录失败: ' + JSON.stringify(cd).slice(0, 200));
    if (cd.timedOut) throw new Error('切目录超时（PowerShell 5.1 不支持 && 的旧问题？）');
    const pwd = await shell.execute('Get-Location', { sessionId: 'smoke' });
    const txt = String(pwd.stdout || '');
    if (!txt.toLowerCase().includes('o-yuan-agent')) throw new Error('cwd 未生效: ' + txt.slice(0, 120));
    shell.close('smoke');
    return '切到 ' + cd.stdout.trim().split('\n')[0];
  });

  // 6. 会话关闭计数
  await check('closeAll 返回真实计数', async () => {
    await shell.execute('echo x', { sessionId: 'cnt1' });
    const r = shell.closeAll();
    if (r.closed !== 1) throw new Error('计数错误: ' + JSON.stringify(r));
    return 'closed=' + r.closed;
  });

  const failed = results.filter(r => !r.ok);
  console.log('\n' + '='.repeat(50));
  console.log('冒烟结果: ' + (results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
  fs.writeFileSync(path.join(ROOT, 'tests', 'smoke-last.json'), JSON.stringify(results, null, 2), 'utf8');
  process.exit(failed.length ? 1 : 0);
})();
