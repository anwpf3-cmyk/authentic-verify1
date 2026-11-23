# ============================================================================================
# Ксенон: сервер модели + бесплатный туннель + адрес для сайта (вставьте ЦЕЛИКОМ в одну ячейку Kaggle)
#
# Нужно в ноутбуке:  Accelerator = GPU T4 (x2 или x1),  Internet = On,
#                    Add-ons -> Secrets: HF_TOKEN, GH_TOKEN, GIST_ID (у каждого стоит галочка «подключить к ноутбуку»).
# Ячейка работает, пока вы её не остановите (■) или не пройдёт MAX_HOURS. ВСЁ ЭТО ВРЕМЯ тратится квота GPU.
# ============================================================================================
import os, sys, time, json, subprocess, requests
from kaggle_secrets import UserSecretsClient
from huggingface_hub import hf_hub_download

REPO_ID  = "mognureal/xenon_3.6"      # ваш репозиторий на Hugging Face
FILENAME = "xenon-q8_0.gguf"
MAX_HOURS = 2.0                       # автостоп: защищает недельную квоту GPU (поставьте меньше, если квоты мало)
N_CTX = 16384                         # длина контекста: хватает для документов и истории
PORT  = 8000

s = UserSecretsClient()
HF_TOKEN, GH_TOKEN, GIST_ID = s.get_secret("HF_TOKEN"), s.get_secret("GH_TOKEN"), s.get_secret("GIST_ID")

def set_gist(url):
    """Записывает адрес сервера в Gist; сайт читает его оттуда. Пустая строка = «сервер выключен»."""
    r = requests.patch(f"https://api.github.com/gists/{GIST_ID}",
                       headers={"Authorization": f"token {GH_TOKEN}", "Accept": "application/vnd.github+json"},
                       json={"files": {"api_url.json": {"content": json.dumps({"url": url})}}}, timeout=30)
    return r.status_code == 200

def tail(path, n=25):
    try: return "".join(open(path, encoding="utf-8", errors="ignore").readlines()[-n:])
    except Exception: return "(лог пуст)"

def pip(*args):
    return subprocess.run([sys.executable, "-m", "pip", "install", "-q", *args]).returncode

print("1/5  Скачиваю модель с Hugging Face (≈4,5 ГБ, 1–3 минуты)...")
model_path = hf_hub_download(repo_id=REPO_ID, filename=FILENAME, token=HF_TOKEN)

print("2/5  Устанавливаю движок (llama-cpp-python с поддержкой видеокарты)...")
if pip("llama-cpp-python[server]", "--extra-index-url", "https://abetlen.github.io/llama-cpp-python/whl/cu124") != 0:
    print("     готовая сборка не подошла, собираю из исходников (10–20 минут)...")
    env = dict(os.environ, CMAKE_ARGS="-DGGML_CUDA=on", FORCE_CMAKE="1")
    if subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "llama-cpp-python[server]"], env=env).returncode != 0:
        raise SystemExit("Не удалось установить llama-cpp-python. Пришлите последние строки вывода выше.")
pip("pycloudflared")

print("3/5  Запускаю модель в видеокарте...")
log_path = "server.log"
server = subprocess.Popen(
    [sys.executable, "-m", "llama_cpp.server", "--model", model_path, "--model_alias", "xenon",
     "--n_gpu_layers", "-1", "--n_ctx", str(N_CTX), "--host", "127.0.0.1", "--port", str(PORT)],
    stdout=open(log_path, "w"), stderr=subprocess.STDOUT)
t0 = time.time()
while True:                                                        # ждём готовности, а не «спим 15 секунд»
    if server.poll() is not None:
        raise SystemExit("Сервер модели упал при запуске. Последние строки лога:\n" + tail(log_path))
    try:
        if requests.get(f"http://127.0.0.1:{PORT}/v1/models", timeout=3).ok: break
    except Exception: pass
    if time.time() - t0 > 300:
        raise SystemExit("Сервер не запустился за 5 минут. Лог:\n" + tail(log_path))
    time.sleep(3)
print(f"     готов за {int(time.time() - t0)} с. Пробный запрос...")
r = requests.post(f"http://127.0.0.1:{PORT}/v1/chat/completions", json={"model": "xenon", "max_tokens": 24, "stop": ["<|im_end|>"],
                  "messages": [{"role": "user", "content": "Привет!"}]}, timeout=180)
print("     ответ модели (обрезан):", repr(r.json()["choices"][0]["message"]["content"][:120]))

print("4/5  Открываю туннель Cloudflare (бесплатный, адрес временный)...")
from pycloudflared import try_cloudflare
public_url = None
for attempt in range(3):
    try:
        public_url = try_cloudflare(port=PORT).tunnel; break
    except Exception as e:
        print("     туннель не поднялся, повтор:", str(e)[:120]); time.sleep(5)
if not public_url: raise SystemExit("Не удалось открыть туннель.")
try:
    o = requests.options(public_url + "/v1/chat/completions", headers={"Origin": "https://example.github.io", "Access-Control-Request-Method": "POST"}, timeout=30)
    print("     CORS (сайту разрешено обращаться):", "да" if o.headers.get("access-control-allow-origin") else "НЕТ — сообщите мне")
except Exception as e:
    print("     проверка CORS не удалась:", str(e)[:100])

print("5/5  Записываю адрес в Gist для сайта...")
if not set_gist(public_url): raise SystemExit("Не удалось записать Gist: проверьте GH_TOKEN (права gist) и GIST_ID.")
print("\n" + "=" * 70 + "\nГОТОВО! Нейросеть запущена. Откройте ваш сайт.\nАдрес сервера:", public_url,
      f"\nАвтостоп через {MAX_HOURS} ч (или нажмите ■ у этой ячейки).\n" + "=" * 70, flush=True)

deadline, last_note = time.time() + MAX_HOURS * 3600, 0
try:
    while time.time() < deadline:
        time.sleep(30)
        if server.poll() is not None:
            print("Сервер модели остановился. Лог:\n" + tail(log_path)); break
        if time.time() - last_note > 600:
            print(f"работает, осталось ≈ {int((deadline - time.time()) / 60)} мин", flush=True); last_note = time.time()
except KeyboardInterrupt:
    print("Остановлено вручную.")
finally:
    try: set_gist("")                                              # сайт увидит «сервер выключен»
    except Exception: pass
    server.terminate(); subprocess.run(["pkill", "-f", "cloudflared"])
    print("Сервер и туннель остановлены. НЕ ЗАБУДЬТЕ нажать ⏻ (выключить сессию), иначе GPU-квота продолжит тратиться.")
