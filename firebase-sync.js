// مزامنة سحابية عبر Firestore — وثيقة واحدة generator/state
// القراءة عامة لصفحة الزبون، والكتابة للمشرف المسجّل فقط (قواعد Firestore)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, doc, onSnapshot, setDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const cfg = window.FIREBASE_CONFIG || {};
const configured = Boolean(cfg.apiKey && cfg.projectId);
window.CloudConfigured = configured;

if (!configured) {
  console.info("Firebase غير مضبوط بعد — يعمل النظام محلياً فقط.");
} else {
  const app = initializeApp(cfg);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const stateRef = doc(db, "generator", "state");
  let applyingRemote = false;
  let saveTimer = null;
  let signedIn = false;

  onAuthStateChanged(auth, (user) => { signedIn = Boolean(user); });

  onSnapshot(stateRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.data();
    if (!data || !data.state) return;
    applyingRemote = true;
    try {
      window.CloudHooks?.applyCloudState(JSON.parse(data.state));
    } finally {
      applyingRemote = false;
    }
  }, (err) => console.error("Firestore read error", err));

  // تُستدعى من saveDatabase في صفحة الإدارة
  window.CloudSave = (state) => {
    if (applyingRemote) return;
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
        await setDoc(stateRef, {
          state: JSON.stringify(state),
          updatedAt: serverTimestamp()
        });
      } catch (e) {
        console.error("Firestore write error", e);
        alert("تعذر الحفظ السحابي: " + e.message);
      }
    }, 600);
  };

  window.CloudSignIn = async (email, password) => {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    // أول تسجيل دخول: ارفع الحالة المحلية الحالية إذا كانت السحابة فارغة
    const local = window.CloudHooks?.getState?.();
    if (local) window.CloudSave(local);
    return cred.user.email;
  };
}
