export type ScoreColumnSlot = 'midterm' | 'final';

export interface StoredClassTemplate {
  key: string; // `${ownerId}:${classId}`
  ownerId: string;
  classId: string;
  fileName: string;
  fileSize: number;
  buffer: ArrayBuffer;
  sheetName: string;
  headerRow: number; // 1-indexed
  dataStartRow: number; // 1-indexed
  nameCol: number; // 1-indexed (e.g., 2 for B)
  givenNameCol: number | null; // optional separate "Tên" column when split Họ đệm + Tên
  midtermCol: number; // 1-indexed (e.g., 10 for J)
  finalCol: number; // 1-indexed (e.g., 11 for K)
  activeSlot: ScoreColumnSlot;
  updatedAt: number;
}

const DB_NAME = 'chambai_templates_v1';
const DB_VERSION = 1;
const STORE_NAME = 'templates';

function openTemplateDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Không mở được bộ nhớ trình duyệt.'));
  });
}

export function makeTemplateKey(ownerId: string, classId: string): string {
  return `${ownerId}:${classId}`;
}

export async function loadClassTemplate(
  ownerId: string,
  classId: string
): Promise<StoredClassTemplate | null> {
  if (!ownerId || !classId || typeof window === 'undefined' || !window.indexedDB) {
    return null;
  }
  const db = await openTemplateDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(makeTemplateKey(ownerId, classId));
    req.onsuccess = () => resolve((req.result as StoredClassTemplate) || null);
    req.onerror = () => reject(req.error || new Error('Không đọc được file Excel mẫu.'));
    tx.oncomplete = () => db.close();
  });
}

export async function saveClassTemplate(tpl: StoredClassTemplate): Promise<void> {
  const db = await openTemplateDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(tpl);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('Không lưu được file Excel mẫu.'));
    tx.oncomplete = () => db.close();
  });
}

export async function deleteClassTemplate(ownerId: string, classId: string): Promise<void> {
  const db = await openTemplateDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(makeTemplateKey(ownerId, classId));
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('Không xóa được file Excel mẫu.'));
    tx.oncomplete = () => db.close();
  });
}
