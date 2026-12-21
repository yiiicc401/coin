// 註冊 / 登入與雲端同步（Firebase Authentication + Cloud Firestore）
// 設定值放在 firebase-config.js；沒有設定時網站仍可使用，只是資料只存在這台裝置。
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
const hooks = () => window.cloudHooks;
const config = window.FIREBASE_CONFIG;

window.cloudApi = { ready: false };

if (config && config.apiKey) {
  try {
    const [{ initializeApp }, A, F] = await Promise.all([
      import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`),
    ]);
    const app = initializeApp(config);
    const auth = A.getAuth(app);
    const db = F.getFirestore(app);
    auth.languageCode = 'zh-TW';
    const device = Math.random().toString(36).slice(2); // 用來忽略自己寫入的變更
    let unsub = null;
    const userDoc = uid => F.doc(db, 'users', uid);

    window.cloudApi = {
      ready: true,
      signIn: (email, pw) => A.signInWithEmailAndPassword(auth, email, pw),
      signUp: (email, pw) => A.createUserWithEmailAndPassword(auth, email, pw),
      async google() {
        const p = new A.GoogleAuthProvider();
        try { await A.signInWithPopup(auth, p); }
        catch (e) { if (e.code === 'auth/popup-blocked') await A.signInWithRedirect(auth, p); else throw e; }
      },
      reset: email => A.sendPasswordResetEmail(auth, email),
      // 問 AI：Worker 用這個 token 確認是哪位登入的使用者（每人每天有次數上限）
      async idToken() {
        const u = auth.currentUser; if (!u) throw new Error('請先登入');
        return u.getIdToken();
      },
      signOut: () => A.signOut(auth),
      // LINE 綁定：產生 10 分鐘有效的 6 碼綁定碼，使用者傳給 LINE 官方帳號後由 Worker 完成綁定
      async createLinkCode() {
        const u = auth.currentUser; if (!u) throw new Error('請先登入');
        const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', rnd = crypto.getRandomValues(new Uint8Array(6));
        const code = Array.from(rnd, x => abc[x % 32]).join('');
        const exp = Date.now() + 10 * 60_000;
        await F.setDoc(F.doc(db, 'linkCodes', code), { uid: u.uid, exp });
        return { code, exp };
      },
      watchLink(cb) {
        const u = auth.currentUser; if (!u) { cb(null); return () => {}; }
        return F.onSnapshot(F.doc(db, 'lineLinks', u.uid), s => cb(s.exists() ? s.data() : null), () => cb(null));
      },
      async unlink() {
        const u = auth.currentUser; if (u) await F.deleteDoc(F.doc(db, 'lineLinks', u.uid));
      },
      async save(data) {
        const u = auth.currentUser; if (!u) return;
        await F.setDoc(userDoc(u.uid), { ...data, device, updatedAt: F.serverTimestamp() });
      },
    };

    A.onAuthStateChanged(auth, async user => {
      if (unsub) { unsub(); unsub = null; }
      if (!user) { hooks().onSignOut(); return; }
      try {
        const snap = await F.getDoc(userDoc(user.uid));
        await hooks().onSignIn({ uid: user.uid, email: user.email, displayName: user.displayName }, snap.exists() ? snap.data() : null);
        // 即時接收其他裝置的變更
        unsub = F.onSnapshot(userDoc(user.uid), s => {
          if (!s.exists() || s.metadata.hasPendingWrites) return;
          const d = s.data();
          if (d.device !== device) hooks().onRemote(d);
        }, e => hooks().onError(e.message));
      } catch (e) { hooks().onError(e.message); }
    });
  } catch (e) {
    console.error('Firebase 載入失敗', e);
    window.cloudApi = { ready: false, error: e.message };
  }
}
