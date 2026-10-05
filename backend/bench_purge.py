import asyncio
import time
from app.storage import ObjectStorage
from app.settings import Settings

class MockStorage:
    async def delete(self, key):
        await asyncio.sleep(0.01) # Simulate network latency
        if key == "fail":
            raise Exception("Failure")

async def sequential_delete(storage, keys):
    start = time.time()
    for key in keys:
        try:
            await storage.delete(key)
        except Exception:
            pass
    return time.time() - start

async def concurrent_delete(storage, keys):
    start = time.time()
    await asyncio.gather(*(storage.delete(key) for key in keys), return_exceptions=True)
    return time.time() - start

async def main():
    storage = MockStorage()
    keys = [f"key_{i}" for i in range(100)] + ["fail"]

    seq_time = await sequential_delete(storage, keys)
    print(f"Sequential: {seq_time:.4f}s")

    con_time = await concurrent_delete(storage, keys)
    print(f"Concurrent: {con_time:.4f}s")

if __name__ == "__main__":
    asyncio.run(main())
