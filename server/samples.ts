import type { VirtualFile } from './types.ts';

export interface SampleGameInfo {
  url: string;
  label: string;
  genre: string;
  description: string;
}

export const SAMPLE_GAMES: SampleGameInfo[] = [
  {
    url: 'sample://space-sentinel',
    label: 'Space Sentinel',
    genre: 'HTML5 Canvas Arcade',
    description: 'Jogo de nave em Canvas 2D com HUD em tempo real, loja de melhorias e menus em inglês.',
  },
  {
    url: 'sample://eldoria-chronicles',
    label: 'Eldoria Chronicles',
    genre: 'RPG Web + JSON i18n',
    description: 'Aventura RPG com diálogos em JSON, inventário, missões e detecção de idioma sem PT-BR.',
  },
];

function createFile(filePath: string, mimeType: string, content: string): VirtualFile {
  return {
    path: filePath,
    mimeType,
    content: Buffer.from(content, 'utf-8'),
    isText: true,
  };
}

export function getSampleGameFiles(sampleUrl: string): { title: string; files: Map<string, VirtualFile> } | null {
  if (sampleUrl === 'sample://space-sentinel') {
    const files = new Map<string, VirtualFile>();

    const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Space Sentinel — Orbital Defense</title>
  <link rel="stylesheet" href="styles/game.css" />
</head>
<body>
  <div class="shell">
    <header class="hud-bar">
      <div class="brand">Space Sentinel</div>
      <div class="actions">
        <button id="btn-shop" type="button">Upgrade Hangar</button>
        <button id="btn-pause" type="button">Pause</button>
        <button id="btn-restart" type="button">Restart Mission</button>
      </div>
    </header>

    <main class="stage-wrap">
      <canvas id="game-canvas" width="760" height="440"></canvas>

      <div id="start-overlay" class="overlay">
        <h1>Orbital Sector Under Siege</h1>
        <p>Pilot the MK-IV interceptor, destroy incoming asteroid cruisers, and collect energy cores.</p>
        <div class="controls-hint">Move with Arrow Keys or WASD · Shoot with Spacebar</div>
        <button id="btn-start" class="primary" type="button">Launch Mission</button>
      </div>

      <div id="shop-overlay" class="overlay hidden">
        <h2>Upgrade Hangar</h2>
        <p>Spend collected energy cores to reinforce your starfighter.</p>
        <div class="shop-grid">
          <div class="shop-item">
            <strong>Rapid Thrusters</strong>
            <span>Increases ship maneuver speed by 20%</span>
            <button data-upgrade="speed" type="button">Install (30 Cores)</button>
          </div>
          <div class="shop-item">
            <strong>Twin Plasma Cannons</strong>
            <span>Fires dual bolts for higher damage output</span>
            <button data-upgrade="weapon" type="button">Install (50 Cores)</button>
          </div>
          <div class="shop-item">
            <strong>Emergency Hull Repair</strong>
            <span>Restores +40 hull integrity immediately</span>
            <button data-upgrade="repair" type="button">Repair (25 Cores)</button>
          </div>
        </div>
        <button id="btn-close-shop" type="button">Return to Battle</button>
      </div>
    </main>
  </div>
  <script src="scripts/engine.js"></script>
</body>
</html>`;

    const gameCss = `* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: #060913;
  color: #e2e8f0;
  font-family: system-ui, -apple-system, sans-serif;
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  padding: 16px;
}
.shell {
  width: 100%;
  max-width: 780px;
  border: 1px solid #1e293b;
  border-radius: 12px;
  background: #0d1322;
  overflow: hidden;
}
.hud-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #1e293b;
  background: #0b101d;
}
.brand { font-weight: 700; font-size: 16px; color: #f8fafc; }
.actions { display: flex; gap: 8px; }
button {
  background: #1e293b;
  color: #f1f5f9;
  border: 1px solid #334155;
  border-radius: 8px;
  padding: 7px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
button:hover { background: #334155; }
button.primary {
  background: #2563eb;
  border-color: #3b82f6;
  color: #ffffff;
  padding: 10px 20px;
  font-size: 14px;
}
button.primary:hover { background: #1d4ed8; }
.stage-wrap { position: relative; width: 100%; aspect-ratio: 760 / 440; background: #03060d; }
canvas { width: 100%; height: 100%; display: block; }
.overlay {
  position: absolute;
  inset: 0;
  background: rgba(6, 9, 19, 0.88);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 24px;
  gap: 14px;
}
.overlay.hidden { display: none; }
.overlay h1, .overlay h2 { font-size: 24px; color: #ffffff; }
.overlay p { max-width: 460px; font-size: 14px; color: #94a3b8; line-height: 1.5; }
.controls-hint { font-size: 12px; color: #60a5fa; }
.shop-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; width: 100%; max-width: 660px; margin: 6px 0; }
.shop-item { background: #11192c; border: 1px solid #1e293b; border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; text-align: left; }
.shop-item strong { font-size: 13px; color: #f8fafc; }
.shop-item span { font-size: 12px; color: #94a3b8; flex: 1; }`;

    const engineJs = `(() => {
  const canvas = document.getElementById('game-canvas');
  const ctx = canvas.getContext('2d');
  const startOverlay = document.getElementById('start-overlay');
  const shopOverlay = document.getElementById('shop-overlay');

  let running = false;
  let paused = false;
  let gameOver = false;
  let score = 0;
  let wave = 1;
  let cores = 40;
  let hull = 100;
  let speed = 5;
  let dualCannon = false;
  let statusBanner = "System Ready";

  const keys = {};
  const player = { x: 380, y: 380, w: 34, h: 28, cooldown: 0 };
  let bullets = [];
  let enemies = [];
  let stars = Array.from({ length: 48 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    s: 1 + Math.random() * 2
  }));

  function spawnWave() {
    enemies = [];
    const count = 4 + wave * 2;
    for (let i = 0; i < count; i++) {
      enemies.push({
        x: 40 + ((i * 95) % (canvas.width - 80)),
        y: -40 - Math.floor(i / 7) * 52,
        w: 32,
        h: 26,
        hp: wave >= 3 ? 2 : 1,
        vy: 1.0 + wave * 0.18
      });
    }
    statusBanner = "Incoming Enemy Wave " + wave;
  }

  function resetGame() {
    score = 0;
    wave = 1;
    cores = 40;
    hull = 100;
    speed = 5;
    dualCannon = false;
    gameOver = false;
    paused = false;
    running = true;
    bullets = [];
    player.x = 380;
    startOverlay.classList.add('hidden');
    shopOverlay.classList.add('hidden');
    spawnWave();
  }

  document.getElementById('btn-start').addEventListener('click', resetGame);
  document.getElementById('btn-restart').addEventListener('click', resetGame);
  document.getElementById('btn-pause').addEventListener('click', () => {
    if (!running || gameOver) return;
    paused = !paused;
  });
  document.getElementById('btn-shop').addEventListener('click', () => {
    if (!running || gameOver) return;
    paused = true;
    shopOverlay.classList.remove('hidden');
  });
  document.getElementById('btn-close-shop').addEventListener('click', () => {
    shopOverlay.classList.add('hidden');
    paused = false;
  });

  document.querySelectorAll('[data-upgrade]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.getAttribute('data-upgrade');
      if (kind === 'speed' && cores >= 30) {
        cores -= 30;
        speed += 1.5;
        statusBanner = "Thrusters Upgraded";
      } else if (kind === 'weapon' && cores >= 50 && !dualCannon) {
        cores -= 50;
        dualCannon = true;
        statusBanner = "Twin Cannons Online";
      } else if (kind === 'repair' && cores >= 25 && hull < 100) {
        cores -= 25;
        hull = Math.min(100, hull + 40);
        statusBanner = "Hull Repaired";
      } else {
        statusBanner = "Insufficient Energy Cores";
      }
    });
  });

  window.addEventListener('keydown', (e) => { keys[e.code] = true; });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });

  function update() {
    stars.forEach((st) => {
      st.y += st.s * 0.6;
      if (st.y > canvas.height) { st.y = 0; st.x = Math.random() * canvas.width; }
    });
    if (!running || paused || gameOver) return;

    if (keys['ArrowLeft'] || keys['KeyA']) player.x -= speed;
    if (keys['ArrowRight'] || keys['KeyD']) player.x += speed;
    player.x = Math.max(24, Math.min(canvas.width - 24, player.x));

    if (player.cooldown > 0) player.cooldown--;
    if ((keys['Space'] || keys['ArrowUp'] || keys['KeyW']) && player.cooldown <= 0) {
      if (dualCannon) {
        bullets.push({ x: player.x - 10, y: player.y - 12 });
        bullets.push({ x: player.x + 10, y: player.y - 12 });
      } else {
        bullets.push({ x: player.x, y: player.y - 14 });
      }
      player.cooldown = 11;
    }

    bullets.forEach((b) => { b.y -= 8; });
    bullets = bullets.filter((b) => b.y > -10);

    for (let i = enemies.length - 1; i >= 0; i--) {
      const en = enemies[i];
      en.y += en.vy;
      if (en.y > canvas.height + 10) {
        enemies.splice(i, 1);
        hull -= 20;
        if (hull <= 0) { hull = 0; gameOver = true; }
        continue;
      }
      for (let j = bullets.length - 1; j >= 0; j--) {
        const b = bullets[j];
        if (Math.abs(b.x - en.x) < 18 && Math.abs(b.y - en.y) < 16) {
          bullets.splice(j, 1);
          en.hp -= 1;
          if (en.hp <= 0) {
            enemies.splice(i, 1);
            score += 100;
            cores += 5;
          }
          break;
        }
      }
    }

    if (enemies.length === 0 && !gameOver) {
      wave += 1;
      spawnWave();
    }
  }

  function render() {
    ctx.fillStyle = '#03060d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#475569';
    stars.forEach((st) => ctx.fillRect(st.x, st.y, st.s, st.s));

    // Player Ship
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(player.x, player.y - 16);
    ctx.lineTo(player.x - 16, player.y + 14);
    ctx.lineTo(player.x + 16, player.y + 14);
    ctx.closePath();
    ctx.fill();

    // Bullets
    ctx.fillStyle = '#fde047';
    bullets.forEach((b) => ctx.fillRect(b.x - 2, b.y - 8, 4, 12));

    // Enemies
    enemies.forEach((en) => {
      ctx.fillStyle = en.hp > 1 ? '#f97316' : '#ef4444';
      ctx.fillRect(en.x - 15, en.y - 12, 30, 24);
    });

    // Canvas HUD rendered in real time via fillText
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('Score: ' + score, 16, 26);
    ctx.fillText('Wave ' + wave, 150, 26);
    ctx.fillText('Energy Cores: ' + cores, 250, 26);
    ctx.fillText('Hull: ' + hull + '%', 430, 26);
    ctx.fillStyle = '#93c5fd';
    ctx.fillText(statusBanner, 560, 26);

    if (paused && shopOverlay.classList.contains('hidden')) {
      ctx.fillStyle = 'rgba(3, 6, 13, 0.72)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Mission Paused', canvas.width / 2, canvas.height / 2);
      ctx.textAlign = 'left';
    }

    if (gameOver) {
      ctx.fillStyle = 'rgba(3, 6, 13, 0.8)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f87171';
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Ship Destroyed — Game Over', canvas.width / 2, canvas.height / 2 - 14);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText('Click Restart Mission to try again', canvas.width / 2, canvas.height / 2 + 18);
      ctx.textAlign = 'left';
    }
  }

  function loop() {
    update();
    render();
    requestAnimationFrame(loop);
  }
  loop();
})();`;

    files.set('index.html', createFile('index.html', 'text/html; charset=utf-8', indexHtml));
    files.set('styles/game.css', createFile('styles/game.css', 'text/css; charset=utf-8', gameCss));
    files.set('scripts/engine.js', createFile('scripts/engine.js', 'application/javascript; charset=utf-8', engineJs));

    return { title: 'Space Sentinel — Orbital Defense', files };
  }

  if (sampleUrl === 'sample://eldoria-chronicles') {
    const files = new Map<string, VirtualFile>();

    const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Eldoria Chronicles — Text Quest</title>
  <link rel="stylesheet" href="styles/theme.css" />
</head>
<body>
  <div class="rpg-frame">
    <header class="rpg-top">
      <div>
        <h1 id="game-title">Eldoria Chronicles</h1>
        <p id="lang-status" class="muted">Language: English</p>
      </div>
      <div class="stats">
        <span id="stat-hp">Health: 100/100</span>
        <span id="stat-gold">Gold: 25</span>
        <span id="stat-level">Hero Level: 1</span>
      </div>
    </header>

    <section class="scene-box">
      <h2 id="scene-heading">Loading quest...</h2>
      <p id="scene-body"></p>
      <div id="choices" class="choices"></div>
    </section>

    <aside class="inventory-bar">
      <strong id="inv-title">Backpack</strong>
      <span id="inv-items">Rusty Sword, Healing Herb</span>
    </aside>
  </div>
  <script src="scripts/rpg.js"></script>
</body>
</html>`;

    const themeCss = `* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: #0f141e; color: #e2e8f0; font-family: Georgia, serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 20px; }
.rpg-frame { width: 100%; max-width: 720px; background: #161d2b; border: 1px solid #2b3648; border-radius: 12px; overflow: hidden; }
.rpg-top { display: flex; justify-content: space-between; align-items: center; padding: 18px 22px; border-bottom: 1px solid #2b3648; background: #111723; }
.rpg-top h1 { font-size: 20px; color: #f8fafc; }
.muted { font-family: system-ui, sans-serif; font-size: 12px; color: #94a3b8; margin-top: 4px; }
.stats { display: flex; gap: 16px; font-family: system-ui, sans-serif; font-size: 13px; color: #fbbf24; font-weight: 600; }
.scene-box { padding: 26px 22px; min-height: 250px; display: flex; flex-direction: column; gap: 16px; }
.scene-box h2 { font-size: 22px; color: #93c5fd; }
.scene-box p { font-size: 16px; line-height: 1.65; color: #cbd5e1; }
.choices { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
.choices button { text-align: left; font-family: system-ui, sans-serif; font-size: 14px; font-weight: 600; padding: 11px 16px; background: #1f293d; color: #f8fafc; border: 1px solid #334155; border-radius: 8px; cursor: pointer; }
.choices button:hover { background: #29364f; border-color: #60a5fa; }
.inventory-bar { display: flex; gap: 12px; align-items: center; padding: 14px 22px; border-top: 1px solid #2b3648; background: #111723; font-family: system-ui, sans-serif; font-size: 13px; color: #cbd5e1; }`;

    const enLocale = JSON.stringify({
      supportedLanguages: ["en"],
      ui: {
        languageLabel: "Active Language: English",
        backpackTitle: "Traveler's Backpack",
        healthPrefix: "Health",
        goldPrefix: "Gold Coins",
        levelPrefix: "Hero Level"
      },
      scenes: {
        gate: {
          title: "The Whispering Gate of Eldoria",
          body: "Mist curls around the ancient stone archway. A hooded lantern keeper blocks the bridge, waiting for travelers brave enough to enter the Sunken Library.",
          choices: [
            { label: "Ask the keeper about the Sunken Library", next: "library" },
            { label: "Offer 10 Gold Coins for a blessed torch", next: "torch" }
          ]
        },
        library: {
          title: "Hall of Forgotten Scrolls",
          body: "Inside the flooded vault, luminous runes drift above a pedestal. You recover the Crystal Astrolabe and gain valuable combat wisdom!",
          choices: [
            { label: "Return to the Whispering Gate", next: "gate" },
            { label: "Descend into the Dragon Crypt", next: "crypt" }
          ]
        },
        torch: {
          title: "The Blessed Flame",
          body: "The lantern keeper smiles and hands you an eternal torch. Shadows retreat before your path, granting +1 Hero Level.",
          choices: [
            { label: "Enter the Hall of Forgotten Scrolls", next: "library" }
          ]
        },
        crypt: {
          title: "Chamber of the Ember Drake",
          body: "A slumbering bronze drake guards a chest of royal relics. With steady courage, you claim the Crown of Dawn and complete the chapter!",
          choices: [
            { label: "Play Adventure Again", next: "gate" }
          ]
        }
      }
    }, null, 2);

    const rpgJs = `(() => {
  let localeData = null;
  let hp = 100;
  let gold = 25;
  let level = 1;
  let currentScene = 'gate';

  async function boot() {
    const res = await fetch('locales/en.json');
    localeData = await res.json();
    document.getElementById('lang-status').textContent = localeData.ui.languageLabel;
    document.getElementById('inv-title').textContent = localeData.ui.backpackTitle;
    renderStats();
    renderScene('gate');
  }

  function renderStats() {
    document.getElementById('stat-hp').textContent = localeData.ui.healthPrefix + ': ' + hp + '/100';
    document.getElementById('stat-gold').textContent = localeData.ui.goldPrefix + ': ' + gold;
    document.getElementById('stat-level').textContent = localeData.ui.levelPrefix + ': ' + level;
  }

  function renderScene(key) {
    currentScene = key;
    const sc = localeData.scenes[key];
    document.getElementById('scene-heading').textContent = sc.title;
    document.getElementById('scene-body').textContent = sc.body;
    const box = document.getElementById('choices');
    box.innerHTML = '';
    sc.choices.forEach((choice) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = choice.label;
      btn.addEventListener('click', () => {
        if (choice.next === 'torch' && gold >= 10) {
          gold -= 10;
          level += 1;
        } else if (choice.next === 'crypt') {
          gold += 50;
          level += 1;
        }
        renderStats();
        renderScene(choice.next);
      });
      box.appendChild(btn);
    });
  }

  boot();
})();`;

    files.set('index.html', createFile('index.html', 'text/html; charset=utf-8', indexHtml));
    files.set('styles/theme.css', createFile('styles/theme.css', 'text/css; charset=utf-8', themeCss));
    files.set('locales/en.json', createFile('locales/en.json', 'application/json; charset=utf-8', enLocale));
    files.set('scripts/rpg.js', createFile('scripts/rpg.js', 'application/javascript; charset=utf-8', rpgJs));

    return { title: 'Eldoria Chronicles — Text Quest', files };
  }

  return null;
}
