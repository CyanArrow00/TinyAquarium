# Tiny Aquarium

直接打开[在线试玩](https://tiny-aquarium.tiny-aquarium.workers.dev/)即可玩，并使用公共鱼市。GitHub Pages 等静态托管页面也可直接玩，鱼缸、画板和收藏存在当前浏览器，鱼库提供八种官方作品。

在电脑上双击 `index.html` 会看到鱼缸预览，打开左上角菜单即可从预览进入在线试玩。

如需运行本地 Python 服务，在项目目录执行以下命令，再打开 `http://127.0.0.1:8000/`。Windows 可以使用 `py -3 server.py`。

```sh
python3 server.py
```

服务端将公共鱼库和游客存档保存在 `aquarium.sqlite3`。多个浏览器访问同一服务时共享鱼库，各自使用独立的游客会话。网页和 API 使用同一个地址，部署时由支持 Python 的环境运行服务。

## 试玩

- 新游客有 6 个鱼泡泡和 3 条鱼苗。左键点击水域消耗 1 个鱼泡泡并投放一颗鱼食，右键敲玻璃。
- 可以把鱼食投在不同位置，观察鱼苗如何抢食。达标后约 10 秒开始切换阶段。
- 打开左上角的 `[=]` 菜单，在 `Draw` 完成三个阶段，保存后在 `Collection` 直接领养或定价发布。另一个浏览器或无痕窗口可以在 `Fish` 购买，随后从 `Collection` 把标有 `[TO PLACE]` 的鱼苗放进鱼缸。
- 如果要从新开局重试，可以打开新的无痕会话。也可使用 `python3 server.py --port 8765 --db /tmp/tiny-aquarium-playtest.sqlite3` 启动独立的试玩数据库。

## Cloudflare 在线版

试玩地址：[Tiny Aquarium](https://tiny-aquarium.tiny-aquarium.workers.dev)。

在线版把鱼缸、鱼泡泡、收藏和已购鱼保存在访问者的浏览器。Worker 静态资源和鱼库 API 共用一个地址，D1 保存公开作品和评价。线上和本地鱼库都提供八种官方试玩作品，Python 试玩存档保存在本地 SQLite。

维护者使用 Node.js 22.13.0 或更新版本。运行 `npm ci` 后，可用 `npm test` 校验鱼库接口，用 `npm run dev:cloud` 启动本机 Worker 和本地 D1 环境。

线上 D1 `tiny-aquarium-market` 已在 `wrangler.jsonc` 中绑定。维护者可通过 `npx wrangler login --scopes account:read user:read workers:write workers_scripts:write d1:write` 授权，再运行 `npm run deploy`。部署脚本应用 D1 迁移，并构建和发布 Worker 及网页。已连入 Cloudflare 的 Git 分支可以使用同样的脚本自动部署。

## Python 本地模式鱼库接口

页面通过 [market.js](market.js) 访问同源接口。以下代码可从网页的开发者控制台调用早期单幅字符画的兼容接口。

```js
const market = await import('/market.js');
const guest = await market.getGuest();
const { fish } = await market.publishFish({ name: '金鱼', sprite: '><(((o>', color: 'gold' });
console.log(fish.code);
```

在另一个浏览器或无痕窗口中，使用上一步得到的鱼码。

```js
const market = await import('/market.js');
const page = await market.listFish();
const fish = await market.findFish('填入刚才得到的鱼码');
const purchase = await market.buyFish(fish.code);
console.log(purchase.guest.coins, purchase.guest.owned);
```

- `getGuest()` 返回鱼泡泡余额和已拥有的公开作品。
- `listFish(before)` 返回最近发布的作品。用返回的 `before` 继续翻页，直到它为 `null`。
- `findFish(code)` 用于打开对应作品。鱼码支持大小写和省略连字符。
- `publishFish()` 接收 1 至 5 行 ASCII 字符画，每行最多 11 格。可用颜色为 `gold`、`blue`、`ice`、`ivory`。发布成功后返回唯一鱼码，作品会加入作者自己的收藏。
- `buyFish(code)` 扣除作品标价并全额给作者入账。早期兼容接口发布的作品默认标价为 20 个鱼泡泡。重复购买同一作品仅返回已购记录。
