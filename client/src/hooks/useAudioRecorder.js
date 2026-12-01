import { useState, useRef, useCallback, useEffect } from "react";
import { computeFrameRms, computeVocalTelemetry } from "../utils/audioDsp";

/**
 * useAudioRecorder hook
 * Manages the microphone stream, recording lifecycle, and real-time vocal energy DSP.
 * Version 7.1: Hardware Decoupling + Browser RMS Telemetry.
 */
export function useAudioRecorder() {
  const [status, setStatus] = useState('idle'); // 'idle' | 'recording' | 'processing' | 'ready'
  const [audioUrl, setAudioUrl] = useState(null);
  const [audioBlob, setAudioBlob] = useState(null);
  const [vocalTelemetry, setVocalTelemetry] = useState(null);
  const [stream, setStream] = useState(null); // State for UI visuals only
  const [error, setError] = useState(null);
  
  const streamRef = useRef(null); // Ref for strict hardware control
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const stopTimeoutRef = useRef(null);
  const startTimestampRef = useRef(0);
  const energySamplesRef = useRef([]);
  const dspIntervalRef = useRef(null);
  const dspAudioCtxRef = useRef(null);

  const cleanupDsp = useCallback(() => {
    if (dspIntervalRef.current) {
      clearInterval(dspIntervalRef.current);
      dspIntervalRef.current = null;
    }
    if (dspAudioCtxRef.current && dspAudioCtxRef.current.state !== 'closed') {
      dspAudioCtxRef.current.close().catch(() => {});
      dspAudioCtxRef.current = null;
    }
  }, []);

  const clearAudio = useCallback(() => {
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
      setAudioBlob(null);
    }
    setVocalTelemetry(null);
    energySamplesRef.current = [];
    setStatus('idle');
  }, [audioUrl]);

  const startRecording = useCallback(async () => {
    console.log("[Recorder] startRecording hook entry");
    try {
      setError(null);
      chunksRef.current = [];
      energySamplesRef.current = [];

      // Hardware Acquisition
      const newStream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      
      // Hardware Decoupling: Ref holds the live stream, State drives the UI
      streamRef.current = newStream;
      setStream(newStream);

      const types = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
        'audio/aac'
      ];
      
      let mimeType = types.find(t => MediaRecorder.isTypeSupported(t)) || 'audio/webm';
      console.log(`[Recorder] Selected MIME: ${mimeType}`);

      const options = { mimeType };
      const mediaRecorder = new MediaRecorder(newStream, options);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = () => {
        if (stopTimeoutRef.current) clearTimeout(stopTimeoutRef.current);
        cleanupDsp();

        const elapsedSec = startTimestampRef.current > 0
          ? (performance.now() - startTimestampRef.current) / 1000
          : 0;
        const telemetry = computeVocalTelemetry(energySamplesRef.current, elapsedSec);
        setVocalTelemetry(telemetry);
        
        // 1. Final Flush Logic: Capture chunks immediately
        const finalChunks = [...chunksRef.current];
        
        // 2. Commit Blobs
        const finalType = mediaRecorder.mimeType || 'audio/webm';
        const blob = new Blob(finalChunks, { type: finalType });
        const url = URL.createObjectURL(blob);
        
        setAudioUrl(url);
        setAudioBlob(blob);
        
        // 3. Hardware Release
        if (streamRef.current) {
          streamRef.current.getTracks().forEach(track => track.stop());
          streamRef.current = null;
        }
        setStream(null);
        chunksRef.current = [];

        // 4. Signal Ready (Absolute final line)
        setStatus('ready');
      };

      clearAudio();
      startTimestampRef.current = performance.now();

      // Lightweight non-blocking RMS energy sampler (every 100ms)
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          const src = ctx.createMediaStreamSource(newStream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          const timeBuffer = new Uint8Array(analyser.fftSize);
          src.connect(analyser);
          dspAudioCtxRef.current = ctx;

          dspIntervalRef.current = setInterval(() => {
            if (energySamplesRef.current.length < 6000) {
              analyser.getByteTimeDomainData(timeBuffer);
              energySamplesRef.current.push(computeFrameRms(timeBuffer));
            }
          }, 100);
        }
      } catch (dspErr) {
        console.warn("[Recorder] DSP energy sampler unavailable:", dspErr.message);
      }

      mediaRecorder.start(500);
      setStatus('recording');
    } catch (err) {
      cleanupDsp();
      console.error("[Recorder] Start Error:", err);
      setError(err.message || "Could not access microphone.");
      setStatus('idle');
      setStream(null);
      throw err;
    }
  }, [clearAudio, cleanupDsp]); 

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      setStatus('processing');
      
      // Safety timeout for onstop event (3 seconds)
      stopTimeoutRef.current = setTimeout(() => {
        if (status === 'processing') {
          console.error("[Recorder] onstop timeout. Force reset.");
          cleanupDsp();
          setStatus('idle');
          setError("Recording failed to finalize. Check mic and try again.");
        }
      }, 3000);

      mediaRecorderRef.current.stop();
    }
  }, [status, cleanupDsp]);

  // Cleanup effect: Strictly hardware-focused, decoupled from render cycle
  useEffect(() => {
    return () => {
      if (stopTimeoutRef.current) clearTimeout(stopTimeoutRef.current);
      cleanupDsp();
      // Only stop if the ref actually holds a stream
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }
    };
  }, [cleanupDsp]); // Absolute hardware control

  return { 
    status,
    isRecording: status === 'recording',
    audioUrl, 
    audioBlob,
    vocalTelemetry,
    stream,
    error,
    startRecording, 
    stopRecording, 
    clearAudio 
  };
}
