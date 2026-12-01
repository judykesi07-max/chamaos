import { useState, useEffect } from "react";

export default function Meetings() {
  const [meetings, setMeetings] = useState(() => {
    return JSON.parse(localStorage.getItem("meetings") || "[]");
  });

  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [type, setType] = useState("Hybrid"); // Physical | Virtual | Hybrid
  const [location, setLocation] = useState("");
  const [zoomLink, setZoomLink] = useState("");
  const [whatsappLink, setWhatsappLink] = useState("");
  const [description, setDescription] = useState("");

  const saveMeeting = () => {
    if (!title || !date) return alert("Add title and date");
    if ((type === "Physical" || type === "Hybrid") && !location) return alert("Add location");
    if ((type === "Virtual" || type === "Hybrid") && !zoomLink && !whatsappLink) return alert("Add Zoom link or WhatsApp link");

    const newMeeting = { id: Date.now(), title, date, time, type, location, zoomLink, whatsappLink, description };
    const updated = [...meetings, newMeeting];
    setMeetings(updated);
    localStorage.setItem("meetings", JSON.stringify(updated));
    // clear
    setTitle(""); setDate(""); setTime(""); setLocation(""); setZoomLink(""); setWhatsappLink(""); setDescription("");
    alert("Meeting created!");
  };

  return (
    <div style={{ padding: 16, maxWidth: 600, margin: "0 auto" }}>
      <h2>📅 Create Meeting</h2>

      <input placeholder="Meeting Title e.g Monthly Meeting" value={title} onChange={e => setTitle(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />
      <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />
      <input type="time" value={time} onChange={e => setTime(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />

      <label>Meeting Type</label>
      <select value={type} onChange={e => setType(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }}>
        <option>Physical</option>
        <option>Virtual</option>
        <option>Hybrid</option>
      </select>

      {(type === "Physical" || type === "Hybrid") && (
        <input placeholder="Location e.g Church Hall" value={location} onChange={e => setLocation(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />
      )}

      {(type === "Virtual" || type === "Hybrid") && (
        <>
          <input placeholder="Zoom Link e.g https://zoom.us/j/..." value={zoomLink} onChange={e => setZoomLink(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />
          <input placeholder="WhatsApp Group Link e.g https://chat.whatsapp.com/..." value={whatsappLink} onChange={e => setWhatsappLink(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />
        </>
      )}

      <textarea placeholder="Description" value={description} onChange={e => setDescription(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 8 }} />

      <button onClick={saveMeeting} style={{ width: "100%", padding: 12, background: "#16a34a", color: "white", border: "none", borderRadius: 8 }}>Create Meeting</button>

      <h3 style={{ marginTop: 24 }}>Upcoming Meetings</h3>
      {meetings.map(m => (
        <div key={m.id} style={{ border: "1px solid #ddd", borderRadius: 10, padding: 12, marginBottom: 10 }}>
          <b>{m.title}</b> - {m.type}<br />
          {m.date} at {m.time}<br />
          {m.location && <span>📍 {m.location}<br /></span>}
          {m.description && <span>{m.description}<br /></span>}
          {m.zoomLink && <a href={m.zoomLink} target="_blank" rel="noreferrer"><button style={{ marginTop: 8, marginRight: 8, padding: 8, background: "#2563eb", color: "white", border: "none", borderRadius: 6 }}>Join on Zoom</button></a>}
          {m.whatsappLink && <a href={m.whatsappLink} target="_blank" rel="noreferrer"><button style={{ marginTop: 8, padding: 8, background: "#25D366", color: "white", border: "none", borderRadius: 6 }}>Join on WhatsApp</button></a>}
        </div>
      ))}
    </div>
  );
}