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
  const line=() => vscode.window.activeTextEditor?.selection.active.line;
  const file=() => vscode.window.activeTextEditor?.document.uri.fsPath ?? '';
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


  const native = 'workbench.action.compareEditor.nextChange';
  const editor = () => vscode.window.activeTextEditor;
  const place = n => { editor().selection = new vscode.Selection(n, 0, n, 0); };
  place(0);
  await vscode.commands.executeCommand(native);
  await waitFor(()=>line()===1,'first stock hunk');
  const first=line();
  await vscode.commands.executeCommand(native);
  await waitFor(()=>line()===3,'second stock hunk');
  const last=line();

  await vscode.workspace.getConfiguration('crossFileDiffArrows').update(
     'experimentalNativeToolbar',true,vscode.ConfigurationTarget.Global);
  await delay(250);
  place(0);
  flag('click-first');
  await waitFor(()=>line()===first,'first native-mode hunk');
  flag('click-last');
  await waitFor(()=>line()===last,'second native-mode hunk');
  note('PASS: native mode visits the same hunks ('+first+', '+last+') using actual toolbar clicks');
  flag('click-boundary');
  await waitFor(()=>fs.existsSync(join(root,'hint-native.png')), 'experimental hint screenshot');
  assert.equal(line(),last);
  assert.equal(file(),a.fsPath, 'first boundary click must not switch files');
  flag('click-confirm');
  await waitFor(()=>file().endsWith('/b.ts'),'native-mode adjacent file');
  assert.equal(line(),1);
  note('PASS: native mode holds at the boundary, then opens the next diff at its first change');

  await vscode.workspace.getConfiguration('crossFileDiffArrows').update(
    'experimentalNativeToolbar',false,vscode.ConfigurationTarget.Global);
  await delay(250);
  place(0);
  flag('click-restored');
  await waitFor(()=>fs.existsSync(join(root,'restored.png')), 'restored toolbar screenshot');
  await waitFor(()=>line()===1,'native hunk after disabling the experimental mode');
  assert.match(file(),/b\.ts$/);
  note('PASS: disabled experimental mode, leaving the stock toolbar behavior');
 } catch(e) { note('FAILED: '+e.stack); throw e;}
};
