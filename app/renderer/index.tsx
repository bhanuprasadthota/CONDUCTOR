import React from "react";
import ReactDOM from "react-dom/client";

function App() {
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <div style={{ width: "50%", borderRight: "1px solid #ccc" }}>
        <h2>Conductor</h2>
        <textarea style={{ width: "100%", height: "90%" }} />
      </div>
      <div style={{ width: "50%" }}>
        <h2>Browser View</h2>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
