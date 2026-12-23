"use client";

import { FormEvent, useEffect, useState } from "react";
import Image from "next/image";
import { FirebaseError } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  User,
} from "firebase/auth";
import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "../lib/firebase";

const OFFICE = { latitude: -7.387524, longitude: 112.648075 };
const MAX_RADIUS = 300;
const WORK_START_HOUR = 6;
const WORK_END_HOUR = 14;
type Attendance = {
  id: string;
  date: string;
  clockIn?: string;
  clockOut?: string;
  clockInStatus?: string;
  clockOutStatus?: string;
};

function distanceInMeters(lat: number, lng: number) {
  const earth = 6371e3,
    radians = (value: number) => (value * Math.PI) / 180;
  const dLat = radians(lat - OFFICE.latitude),
    dLng = radians(lng - OFFICE.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(OFFICE.latitude)) *
      Math.cos(radians(lat)) *
      Math.sin(dLng / 2) ** 2;
  return earth * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(
    new Date(),
  );
}
function time(value?: string) {
  return value
    ? new Date(value).toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "--:--";
}
function jakartaHourAndMinute(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return {
    hour: Number(parts.find((part) => part.type === "hour")?.value),
    minute: Number(parts.find((part) => part.type === "minute")?.value),
  };
}
function statusForClockIn(date: Date) {
  const { hour, minute } = jakartaHourAndMinute(date);
  return hour < WORK_START_HOUR || (hour === WORK_START_HOUR && minute === 0)
    ? "Tepat waktu"
    : "Terlambat";
}
function statusForClockOut(date: Date) {
  const { hour, minute } = jakartaHourAndMinute(date);
  return hour < WORK_END_HOUR
    ? "Pulang lebih awal"
    : hour === WORK_END_HOUR && minute === 0
      ? "Tepat waktu"
      : "Pulang terlambat";
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState("");
  const [register, setRegister] = useState(false),
    [message, setMessage] = useState(""),
    [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState<Date | null>(null);
  const [location, setLocation] = useState<{
      distance: number;
      accuracy: number;
    } | null>(null),
    [attendance, setAttendance] = useState<Attendance | null>(null),
    [history, setHistory] = useState<Attendance[]>([]);
  const [showRequest, setShowRequest] = useState(false),
    [requestType, setRequestType] = useState("Izin"),
    [requestNote, setRequestNote] = useState("");
  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    if (user) void loadAttendance(user);
  }, [user]);
  useEffect(() => {
    if (!user || !navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        setLocation({
          distance: distanceInMeters(
            position.coords.latitude,
            position.coords.longitude,
          ),
          accuracy: position.coords.accuracy,
        });
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          setMessage(
            "Izin lokasi ditolak. Aktifkan izin lokasi untuk browser ini agar absensi dapat digunakan.",
          );
        } else {
          setMessage("Lokasi belum tersedia. Pastikan GPS perangkat aktif.");
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [user]);
  useEffect(() => {
    const initialTimer = window.setTimeout(() => setCurrentTime(new Date()), 0);
    const timer = window.setInterval(() => setCurrentTime(new Date()), 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, []);
  const insideArea = Boolean(location && location.distance <= MAX_RADIUS),
    canClockIn = insideArea && !attendance?.clockIn,
    canClockOut =
      insideArea && Boolean(attendance?.clockIn) && !attendance?.clockOut;

  function firestoreMessage(error: unknown, action: string) {
    if (error instanceof FirebaseError) {
      if (error.code === "permission-denied")
        return "Akses Firestore ditolak. Buka Firestore > Rules, pasang rules aplikasi, lalu klik Publish.";
      if (error.code === "failed-precondition")
        return "Firestore membutuhkan index. Periksa pesan error di Console browser untuk membuat index yang diminta.";
      if (error.code === "not-found")
        return "Database Firestore belum dibuat pada project Firebase ini.";
      return `Gagal ${action} (${error.code}). Periksa konfigurasi Firebase dan Firestore.`;
    }
    return `Gagal ${action}. Periksa koneksi dan konfigurasi Firebase.`;
  }

  function verifyLocation() {
    if (!navigator.geolocation) {
      setMessage("Browser ini tidak mendukung akses lokasi.");
      return;
    }

    setLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocation({
          distance: distanceInMeters(
            position.coords.latitude,
            position.coords.longitude,
          ),
          accuracy: position.coords.accuracy,
        });
        setLoading(false);
        setMessage("Lokasi berhasil diperbarui.");
      },
      () => {
        setMessage(
          "Lokasi tidak dapat dibaca. Izinkan akses lokasi lalu coba lagi.",
        );
        setLoading(false);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  }

  async function loadAttendance(currentUser: User) {
    try {
      const result = await getDocs(
        query(
          collection(db, "attendance"),
          where("userId", "==", currentUser.uid),
          limit(100),
        ),
      );
      const rows = result.docs
        .map((item) => ({ id: item.id, ...item.data() }) as Attendance)
        .sort((first, second) => second.date.localeCompare(first.date))
        .slice(0, 30);
      setHistory(rows);
      setAttendance(rows.find((item) => item.date === today()) ?? null);
    } catch (error) {
      console.error("Gagal membaca riwayat absensi:", error);
      setMessage(firestoreMessage(error, "membaca riwayat"));
    }
  }
  async function handleAuth(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setMessage("");
    try {
      if (register) await createUserWithEmailAndPassword(auth, email, password);
      else await signInWithEmailAndPassword(auth, email, password);
    } catch {
      setMessage("Login gagal. Periksa email dan password Anda.");
    } finally {
      setLoading(false);
    }
  }
  async function saveAttendance() {
    if (
      !user ||
      !location ||
      location.distance > MAX_RADIUS ||
      (!canClockIn && !canClockOut)
    )
      return;
    const kind = attendance?.clockIn ? "clockOut" : "clockIn";
    setLoading(true);
    try {
      const nowDate = new Date(),
        now = nowDate.toISOString();
      if (!attendance) {
        const clockInStatus = statusForClockIn(nowDate);
        const created = await addDoc(collection(db, "attendance"), {
          userId: user.uid,
          date: today(),
          clockIn: now,
          clockInStatus,
          distance: Math.round(location.distance),
          accuracy: Math.round(location.accuracy),
          createdAt: serverTimestamp(),
        });
        setAttendance({
          id: created.id,
          date: today(),
          clockIn: now,
          clockInStatus,
        });
      } else {
        const clockOutStatus = statusForClockOut(nowDate);
        await updateDoc(doc(db, "attendance", attendance.id), {
          clockOut: now,
          clockOutStatus,
          distance: Math.round(location.distance),
          accuracy: Math.round(location.accuracy),
          updatedAt: serverTimestamp(),
        });
        setAttendance({ ...attendance, clockOut: now, clockOutStatus });
      }
      await loadAttendance(user);
      setMessage(
        kind === "clockIn"
          ? "Clock In berhasil disimpan."
          : "Clock Out berhasil disimpan.",
      );
    } catch (error) {
      console.error("Gagal menyimpan absensi:", error);
      setMessage(firestoreMessage(error, "menyimpan absensi"));
    } finally {
      setLoading(false);
    }
  }
  async function submitRequest(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setLoading(true);
    try {
      await addDoc(collection(db, "leaveRequests"), {
        userId: user.uid,
        type: requestType,
        note: requestNote,
        status: "Menunggu",
        createdAt: serverTimestamp(),
      });
      setShowRequest(false);
      setRequestNote("");
      setMessage("Pengajuan berhasil dikirim dan menunggu pemeriksaan.");
    } catch (error) {
      console.error("Gagal mengirim pengajuan:", error);
      setMessage(firestoreMessage(error, "mengirim pengajuan"));
    } finally {
      setLoading(false);
    }
  }

  if (!user)
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="brand-mark">✓</div>
          <p className="eyebrow">SISTEM ABSENSI</p>
          <h1>Selamat datang</h1>
          <p className="muted">Masuk untuk mencatat kehadiran Anda.</p>
          <form onSubmit={handleAuth} className="stack">
            <label>
              Email
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                placeholder="nama@email.com"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={6}
                placeholder="Minimal 6 karakter"
              />
            </label>
            <button className="primary" disabled={loading}>
              {loading ? "Memproses..." : register ? "Buat akun" : "Masuk"}
            </button>
          </form>
          {message && <p className="alert error">{message}</p>}
          <button
            className="link-button"
            onClick={() => {
              setRegister(!register);
              setMessage("");
            }}
          >
            {register
              ? "Sudah punya akun? Masuk"
              : "Belum punya akun? Buat akun"}
          </button>
        </section>
      </main>
    );
  if (!currentTime)
    return (
      <main className="auth-page">
        <section className="auth-card">
          <p className="muted">Menyiapkan jam realtime...</p>
        </section>
      </main>
    );

  const realtime = new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(currentTime);
  const buttonText = attendance?.clockOut
    ? "Absensi selesai"
    : attendance?.clockIn
      ? "Clock Out"
      : "Clock In";
  const buttonEnabled = attendance?.clockOut
    ? false
    : attendance?.clockIn
      ? canClockOut
      : canClockIn;
  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-shield">
            <Image
              src="/logo.png"
              alt="Logo Pesantren Al-Kautsar"
              width={31}
              height={39}
            />
          </span>
          <div>
            <strong>Absensi</strong>
            <small>PORTAL KARYAWAN</small>
          </div>
        </div>
        <p className="side-label">MENU UTAMA</p>
        <button
          className="side-item active"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        >
          <span>◉</span> Absensi <b>•</b>
        </button>
        <div className="side-spacer" />
        <div className="profile-mini">
          <span className="avatar">{user.email?.[0]?.toUpperCase()}</span>
          <div>
            <strong>{user.email?.split("@")[0]}</strong>
            <small>Karyawan</small>
          </div>
          <button onClick={() => signOut(auth)} aria-label="Keluar">
            ↪
          </button>
        </div>
      </aside>
      <section className="main-content">
        <header className="page-header">
          <div className="page-title">
            <Image
              className="header-logo"
              src="/logo.png"
              alt="Logo Pesantren Al-Kautsar"
              width={403}
              height={505}
              priority
            />
            <span className="header-page-label">Absensi</span>
          </div>
        </header>
        {message && <p className="alert">{message}</p>}
        <section className="hero-attendance">
          <div className="hero-time">{realtime}</div>
          <p className="hero-schedule">
            Jadwal kerja <strong>06.00 – 14.00 WIB</strong>
          </p>
          <div
            className={insideArea ? "location-chip good" : "location-chip bad"}
          >
            {insideArea
              ? `✓ Dalam area kantor (${Math.round(location?.distance ?? 0)} m)`
              : "! Lokasi belum terverifikasi"}
          </div>
          <button
            className="check-location"
            onClick={verifyLocation}
            disabled={loading}
          >
            {loading ? "Memeriksa..." : "↻ Cek ulang lokasi"}
          </button>
          <div className="hero-attendance-row">
            <button
              className="clock-action"
              disabled={!buttonEnabled || loading}
              onClick={saveAttendance}
            >
              {loading ? "Menyimpan..." : buttonText}
            </button>
          </div>
        </section>
        <div className="quick-row">
          <button
            className="request-button"
            onClick={() => setShowRequest(true)}
          >
            ▣ &nbsp; Ajukan Izin / Cuti
          </button>
          <button
            className="location-button"
            onClick={verifyLocation}
            disabled={loading}
          >
            ⌖ &nbsp; {loading ? "Membaca lokasi" : "Verifikasi Lokasi"}
          </button>
        </div>
        <section className="history-section">
          <div className="section-heading">
            <div>
              <p className="eyebrow">AKTIVITAS</p>
              <h2>Riwayat Absensi</h2>
            </div>
            <span className="history-count">{history.length} catatan</span>
          </div>
          <div className="history-table">
            <div className="table-head">
              <span>TANGGAL</span>
              <span>CLOCK IN</span>
              <span>CLOCK OUT</span>
              <span>STATUS</span>
            </div>
            {history.length === 0 ? (
              <div className="empty-row">Belum ada riwayat absensi.</div>
            ) : (
              history.slice(0, 7).map((row) => (
                <div className="table-row" key={row.id}>
                  <span>
                    <strong>{row.date}</strong>
                    <small>{row.clockInStatus || "-"}</small>
                  </span>
                  <span>{time(row.clockIn)}</span>
                  <span>{time(row.clockOut)}</span>
                  <span className="status-badge">
                    {row.clockOutStatus || row.clockInStatus || "Diproses"}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
        {showRequest && (
          <div className="modal-backdrop">
            <form className="modal" onSubmit={submitRequest}>
              <button
                type="button"
                className="close"
                onClick={() => setShowRequest(false)}
              >
                ×
              </button>
              <h2>Pengajuan</h2>
              <p className="muted">Isi informasi pengajuan Anda.</p>
              <label>
                Jenis pengajuan
                <select
                  value={requestType}
                  onChange={(event) => setRequestType(event.target.value)}
                >
                  <option>Izin</option>
                  <option>Cuti</option>
                </select>
              </label>
              <label>
                Catatan
                <textarea
                  value={requestNote}
                  onChange={(event) => setRequestNote(event.target.value)}
                  required
                  rows={5}
                  placeholder="Tuliskan alasan pengajuan..."
                />
              </label>
              <button className="primary full" disabled={loading}>
                {loading ? "Mengirim..." : "Kirim pengajuan"}
              </button>
            </form>
          </div>
        )}
        <nav className="mobile-nav">
          <button className="mobile-nav-active">
            <span>◉</span>Absensi
          </button>
          <button onClick={() => signOut(auth)}>
            <span>↪</span>Keluar
          </button>
        </nav>
      </section>
    </main>
  );
}
