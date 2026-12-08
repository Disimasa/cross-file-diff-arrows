const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const root = process.env.CF_DIAG_ROOT;
const report = join(root, 'report.txt');
const note = s => fs.appendFileSync(report,s+'\n');
const flag = name => fs.writeFileSync(join(root,name),'');
async function waitFor(test, label) {
  for (let i=0; i<100; i++) {
    if (test()) return;
    await delay(50);
  }
  throw Error('Timed out: '+label);
}
exports.run = async function () {
 try {
  await vscode.extensions.getExtension('disimasar.cross-file-diff-arrows').activate();
  const api=(await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1);
  const a=vscode.Uri.file(join(root,'project/a.ts'));
  await waitFor(()=>api.getRepository(a), 'Git repo');
  const line=() => vscode.window.activeTextEditor.selection.active.line;
  const file=() => vscode.window.activeTextEditor.document.uri.fsPath;
  await vscode.commands.executeCommand('vscode.diff',api.toGitUri(a,'~'),a,'a.ts (Working Tree)', {
    preview:true,selection:new vscode.Range(3,0,3,0),
  });
  await delay(400);
  assert.equal(line(),3);
  const before = Date.now();
  await vscode.commands.executeCommand('singleFileDiffArrows.next',a);
  note('First click returned in '+(Date.now()-before)+' ms');
  assert.equal(line(),3);
  assert.equal(file(),a.fsPath);
  flag('capture-hint');
  await waitFor(()=>fs.existsSync(join(root,'hint.png')), 'hint screenshot');
  await vscode.commands.executeCommand('singleFileDiffArrows.next',a);
  await waitFor(()=>file().endsWith('/b.ts'), 'forward diff');
  assert.equal(line(),1);
  await vscode.commands.executeCommand('singleFileDiffArrows.previous',vscode.window.activeTextEditor.document.uri);
  await vscode.commands.executeCommand('singleFileDiffArrows.previous',vscode.window.activeTextEditor.document.uri);
  await waitFor(()=>file()===a.fsPath, 'backward diff');
  assert.equal(line(),3);
  note('PASS: forward and backward direct-to-change navigation in VS Code ' + vscode.version);

  let hits=0;
  const shadow=vscode.commands.registerCommand('workbench.action.compareEditor.nextChange', ()=>{ hits++; });
  flag('click-shadow');
  await waitFor(()=>hits===1, 'native toolbar click reaching shadow');
  assert.equal(line(),3);
  note('PASS: actual native toolbar click reached the shadow command handler');
  shadow.dispose();
  flag('click-restored');
  await waitFor(()=>line()===1,'native arrow restored after dispose');
  note('PASS: after disposal the native toolbar click used the original diff action');
 } catch(e) { note('FAILED: '+e.stack); throw e;}
};
