import { useState } from "react";
import axios from "axios";
import "./Analysis.css";
import Navbar from "../components/Navbar";

function Analysis() {
    const [file, setFile] = useState(null);
    const [status, setStatus] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [analysis, setAnalysis] = useState("");

    const handleAnalyze = async (e) => {
        e.preventDefault();
        if (!file) return;

        setLoading(true);
        setError("");
        setAnalysis("");
        let stage = "upload";

        try {
            const token = localStorage.getItem('token');
            const headers = { Authorization: `Bearer ${token}` };

            setStatus("Uploading resume...");
            const formData = new FormData();
            formData.append('resume', file);
            const uploadRes = await axios.post(
                'http://localhost:5000/api/upload-resume',
                formData,
                { headers }
            );

            stage = "analyze";
            setStatus("Analyzing with AI...");
            const analyzeRes = await axios.post(
                `http://localhost:5000/api/analyze-resume/${uploadRes.data.resumeId}`,
                {},
                { headers  , timeout: 120000 }
            );
            setAnalysis(analyzeRes.data.analysis);
        } catch (err) {
            console.log(err);
            if (stage === "upload") {
                setError("Upload failed. Please check the PDF and try again.");
            } else if (err.response && err.response.status === 429) {
                setError("Too many requests. Please wait a bit before trying again.");
            } 
            else if (err.code === "ECONNABORTED") {
                setError("AI is taking too long. Please try again in a minute.");
            }else {
                setError("Analysis failed. Your resume is saved, please try again later.");
            }
        } finally {
            setLoading(false);
            setStatus("");
        }
    };

    return (
        <>
            <Navbar />
            <div className="analysis-container">
                <div className="analysis-card">
                    <h2>Resume Analysis</h2>
                    <p className="analysis-subtitle">Upload your resume and get AI-powered feedback</p>

                    <form onSubmit={handleAnalyze}>
                        <input
                            type="file"
                            accept=".pdf"
                            onChange={(e) => setFile(e.target.files[0])}
                        />
                        <button type="submit" disabled={loading || !file}>
                            {loading ? "Working..." : "Analyze Resume"}
                        </button>
                    </form>

                    {status && <p className="analysis-status">{status}</p>}
                    {error && <p className="analysis-error">{error}</p>}

                    {analysis && (
                        <div className="analysis-result">
                            <h3>Feedback</h3>
                            <p>{analysis}</p>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}

export default Analysis;