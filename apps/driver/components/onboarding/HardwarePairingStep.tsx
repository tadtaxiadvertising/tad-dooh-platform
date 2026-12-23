import React from "react";
import { motion } from "framer-motion";
import { Smartphone } from "lucide-react";

interface Props {
  onNext: () => void;
  onBack: () => void;
}

export const HardwarePairingStep = ({ onNext, onBack }: Props) => {
  return (
    <motion.div
      key="step2-driver"
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.05 }}
      transition={{ duration: 0.4 }}
      className="flex flex-col h-full"
    >
      <div className="mb-8">
        <h2 className="text-3xl font-bold text-white mb-2">Emparejar Tablet</h2>
        <p className="text-gray-400">
          La vinculación segura todavía no está disponible.
        </p>
      </div>

      <div
        role="status"
        className="flex-1 flex flex-col items-center justify-center gap-4 text-amber-400"
      >
        <Smartphone className="w-12 h-12" />
        <p className="font-semibold">Hardware pendiente de vinculación</p>
        <p className="text-gray-400 text-center">
          Puedes continuar tu inscripción sin confirmar la tablet.
        </p>
      </div>

      <div className="pt-8 mt-auto flex justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="px-8 py-3 bg-white/5 hover:bg-white/10 text-white font-semibold rounded-xl transition-all"
        >
          Atrás
        </button>
        <button
          type="button"
          onClick={onNext}
          className="px-8 py-3 bg-white/10 hover:bg-white/20 text-white font-semibold rounded-xl transition-all"
        >
          Continuar sin vincular
        </button>
      </div>
    </motion.div>
  );
};
