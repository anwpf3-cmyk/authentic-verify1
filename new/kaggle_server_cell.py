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

print("2/5  Подбираю и проверяю движок (llama-cpp-python). Это самый капризный этап: до 10 минут...")
import glob, site

def nvidia_lib_dirs():
    """Папки с библиотеками CUDA: из pip-пакетов nvidia-* и системные."""
    dirs = []
    for sp in set(site.getsitepackages() + [site.getusersitepackages()]):
        dirs += glob.glob(os.path.join(sp, "nvidia", "*", "lib"))
    dirs += [d for d in ("/usr/local/cuda/lib64", "/usr/local/nvidia/lib64", "/usr/lib/x86_64-linux-gnu") if os.path.isdir(d)]
    return dirs

def make_env():
    env = dict(os.environ)
    env["LD_LIBRARY_PATH"] = ":".join(nvidia_lib_dirs() + [env.get("LD_LIBRARY_PATH", "")])
    return env

subprocess.run(["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"])
# зависимости сервера ставим отдельно, а сам движок — только из готовых сборок (--only-binary), чтобы не собирать 20 минут
pip("uvicorn", "fastapi", "pydantic-settings", "sse-starlette", "starlette-context", "pyyaml", "diskcache", "numpy", "jinja2", "typing-extensions")

# Kaggle сейчас на CUDA 13 -> сначала сборка cu130; старые cu12 берут недостающие библиотеки CUDA 12 из pip.
CANDIDATES = [
    ("cu130", "https://abetlen.github.io/llama-cpp-python/whl/cu130", []),
    ("cu125", "https://abetlen.github.io/llama-cpp-python/whl/cu125", ["nvidia-cuda-runtime-cu12", "nvidia-cublas-cu12"]),
    ("cu124", "https://abetlen.github.io/llama-cpp-python/whl/cu124", ["nvidia-cuda-runtime-cu12", "nvidia-cublas-cu12"]),
]
CHECK_CODE = f"""
from llama_cpp import Llama
llm = Llama(model_path={model_path!r}, n_gpu_layers=-1, n_ctx=512, verbose=False)
out = llm.create_chat_completion(messages=[{{"role": "user", "content": "Привет!"}}], max_tokens=8)
print("ENGINE_OK", repr(out["choices"][0]["message"]["content"][:40]))
"""

def engine_ok():
    """Настоящая проверка: импорт + загрузка вашей модели в видеокарту + одно слово. Ловит и CUDA, и «неизвестную архитектуру»."""
    try:
        r = subprocess.run([sys.executable, "-c", CHECK_CODE], env=make_env(), capture_output=True, text=True, timeout=900)
    except subprocess.TimeoutExpired:
        print("     ✗ проверка зависла (>15 мин)"); return False
    if "ENGINE_OK" in r.stdout:
        print("     ✓ движок работает:", r.stdout.strip().splitlines()[-1]); return True
    err = [l for l in (r.stderr + "\n" + r.stdout).splitlines() if l.strip()]
    print("     ✗ не подошёл. Последние строки ошибки:"); print("       " + "\n       ".join(err[-5:])[:900])
    return False

engine = None
for name, index, extra in CANDIDATES:
    print(f"     пробую сборку {name}...")
    if extra: pip(*extra)
    if pip("--no-deps", "--force-reinstall", "--no-cache-dir", "--only-binary=llama-cpp-python", "llama-cpp-python", "--extra-index-url", index) != 0:
        print("     ✗ такой сборки нет / не установилась"); continue
    if engine_ok(): engine = name; break
if not engine:
    raise SystemExit("Ни одна готовая сборка движка не подошла. Пришлите мне ВЕСЬ вывод этого шага (строки с «✗»): подберу другой путь.")
print(f"     выбрана сборка {engine}")
pip("pycloudflared")

print("3/5  Запускаю модель в видеокарте...")
log_path = "server.log"
server = subprocess.Popen(
    [sys.executable, "-m", "llama_cpp.server", "--model", model_path, "--model_alias", "xenon",
     "--n_gpu_layers", "-1", "--n_ctx", str(N_CTX), "--host", "127.0.0.1", "--port", str(PORT)],
    stdout=open(log_path, "w"), stderr=subprocess.STDOUT, env=make_env())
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
