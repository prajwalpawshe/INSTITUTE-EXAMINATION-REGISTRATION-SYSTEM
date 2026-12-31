import { useEffect, useState } from 'react';
import { api } from './api.js';

// The open exam, or null while loading or when registration is closed.
export function useExam(key) {
  const [exam, setExam] = useState(null);
  useEffect(() => { api('/exam').then(setExam, () => setExam(null)); }, [key]);
  return exam;
}
