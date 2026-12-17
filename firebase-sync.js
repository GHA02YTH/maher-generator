// مزامنة سحابية عبر Firestore — نسخة آمنة للخصوصية
// - الحالة الكاملة في generator/state: قراءة وكتابة للمشرف المسجّل فقط، وبدون رمز PIN
// - صفحة الزبون لا تستلم قائمة المشتركين؛ تطلب وثيقة واحدة برقم الهاتف الكامل
//   من lookup/{sha256(phone)} (get فقط، بلا list) فلا تظهر أرقام الهواتف في المفاتيح
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, collection, getDoc, getDocs, onSnapshot, setDoc,
  writeBatch, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const cfg = window.FIREBASE_CONFIG || {};
const configured = Boolean(cfg.apiKey && cfg.projectId);
window.CloudConfigured = configured;

export function normalizePhone(raw) {
  let d = String(raw || "").replace(/[^0-9]/g, "");
  if (d.startsWith("964") && d.length >= 12) d = "0" + d.slice(3);
  return d;
}


async function lookupId(phone) {
  const data = new TextEncoder().encode("maher-generator-lookup-v1:" + phone);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function publicSettings(settings) {
  const s = settings || {};
  return {
    genName: s.genName || "", ownerName: s.ownerName || "",
    genPhone: s.genPhone || "", defaultRate: s.defaultRate || 15000,
    monthlyRates: s.monthlyRates || {}, currency: s.currency || "دينار"
  };
}

if (!configured) {
  console.info("Firebase غير مضبوط بعد — يعمل النظام محلياً فقط.");
} else {
  const app = initializeApp(cfg);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const stateRef = doc(db, "generator", "state");
  const publicRef = doc(db, "generator", "public");
  const isAdmin = Boolean(window.CloudHooks?.isAdmin);
  let applyingRemote = false;
  let saveTimer = null;
  let signedIn = false;
  let knownLookupPhones = new Set();
  let unsubscribeState = null;

  // بحث الزبون: وثيقة واحدة برقم الهاتف الكامل فقط
  window.CloudLookup = async (rawPhone) => {
    const phone = normalizePhone(rawPhone);
    if (phone.length < 10) return null;
    const snap = await getDoc(doc(db, "lookup", await lookupId(phone)));
    if (!snap.exists()) return null;
    const data = snap.data();
    return data?.payload ? JSON.parse(data.payload) : null;
  };

  if (!isAdmin) {
    // إعدادات عامة فقط (اسم المولدة وهاتف المسؤول والأسعار) — بلا بيانات مشتركين
    getDoc(publicRef).then((snap) => {
      if (snap.exists() && snap.data()?.settings) {
        window.CloudHooks?.applyPublicSettings?.(JSON.parse(snap.data().settings));
      }
    }).catch((e) => console.error("Firestore public settings error", e));
  }

  async function seedKnownLookupPhones() {
    try {
      const qs = await getDocs(collection(db, "lookup"));
      knownLookupPhones = new Set(qs.docs.map((d) => d.id));
    } catch (e) { console.error("lookup seed error", e); }
  }

  onAuthStateChanged(auth, async (user) => {
    signedIn = Boolean(user);
    if (!isAdmin) return;
    if (user && !unsubscribeState) {
      await seedKnownLookupPhones();
      unsubscribeState = onSnapshot(stateRef, (snap) => {
        if (!snap.exists() || !snap.data()?.state) return;
        applyingRemote = true;
        try {
          window.CloudHooks?.applyCloudState(JSON.parse(snap.data().state));
        } finally { applyingRemote = false; }
      }, (err) => console.error("Firestore read error", err));
    }
    if (!user && unsubscribeState) { unsubscribeState(); unsubscribeState = null; }
  });

  // تُستدعى من saveDatabase في صفحة الإدارة
  window.CloudSave = (state) => {
    if (applyingRemote || !isAdmin) return;
    if (!signedIn) {
      if (!window.__cloudWarned) {
        window.__cloudWarned = true;
        alert("تنبيه: لم تسجّل دخول Firebase بعد، فالتعديلات محفوظة محلياً فقط ولن تصل الزبائن. سجّل الدخول من الإعدادات.");
      }
      return;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const cleanState = JSON.parse(JSON.stringify(state));
        if (cleanState.settings) delete cleanState.settings.adminPin;
        const pub = publicSettings(cleanState.settings);
        // عمليات مجمعة على دفعات (حد Firestore هو 500 عملية للدفعة)
        const ops = [
          (b) => b.set(stateRef, { state: JSON.stringify(cleanState), updatedAt: serverTimestamp() }),
          (b) => b.set(publicRef, { settings: JSON.stringify(pub), updatedAt: serverTimestamp() })
        ];
        const currentPhones = new Set();
        for (const sub of cleanState.subscribers || []) {
          const phone = normalizePhone(sub.phone);
          if (phone.length < 10) continue;
          const lid = await lookupId(phone);
          currentPhones.add(lid);
          const { notes, ...publicSub } = sub;
          const tx = (cleanState.transactions || []).filter((t) => t.subId === sub.id);
          const payload = JSON.stringify({ sub: publicSub, transactions: tx, settings: pub });
          ops.push((b) => b.set(doc(db, "lookup", lid), { payload, updatedAt: serverTimestamp() }));
        }
        for (const phone of knownLookupPhones) {
          if (!currentPhones.has(phone)) ops.push((b) => b.delete(doc(db, "lookup", phone)));
        }
        for (let i = 0; i < ops.length; i += 400) {
          const batch = writeBatch(db);
          ops.slice(i, i + 400).forEach((op) => op(batch));
          await batch.commit();
        }
        knownLookupPhones = currentPhones;
      } catch (e) {
        console.error("Firestore write error", e);
        alert("تعذر الحفظ السحابي: " + e.message);
      }
    }, 600);
  };

  window.CloudSignIn = async (email, password) => {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    // أول تسجيل دخول: ارفع الحالة المحلية فقط إذا كانت السحابة فارغة فعلاً
    const snap = await getDoc(stateRef);
    if (!snap.exists()) {
      const local = window.CloudHooks?.getState?.();
      if (local) window.CloudSave(local);
    }
    return cred.user.email;
  };
}
