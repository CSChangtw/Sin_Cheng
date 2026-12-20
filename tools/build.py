"""把 src/*.html 中的 %%名稱%% 換成 assets/shots/ 內圖片的 base64，輸出到專案根目錄。"""
import base64, re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
shots = root / 'assets' / 'shots'
mime = {'.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg'}
blank = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
def uri(name):
    for ext, m in mime.items():
        f = shots / (name + ext)
        if f.exists():
            return f'data:{m};base64,' + base64.b64encode(f.read_bytes()).decode()
    print('缺少圖片：', name)
    return blank
for f in sorted((root / 'src').glob('*.html')):
    out = re.sub(r'%%([\w-]+)%%', lambda m: uri(m.group(1)), f.read_text(encoding='utf-8'))
    (root / f.name).write_text(out, encoding='utf-8')
    print(f.name, len(out.encode()) // 1024, 'KB')
