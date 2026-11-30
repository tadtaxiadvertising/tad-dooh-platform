import React from 'react';
import clsx from 'clsx';

// Motion Play: vectorized from the approved TAD brand reference.
export function TADLogo({
  className = 'h-12',
  showText = true,
  textColor = 'text-white',
  variant,
  style,
}: {
  className?: string;
  showText?: boolean;
  textColor?: string;
  variant?: 'light' | 'dark';
  style?: React.CSSProperties;
}) {
  const ink = variant === 'light' ? '#101010' : variant === 'dark' ? '#FFFFFF' : 'currentColor';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={showText ? '0 0 450 100' : '0 0 180 100'}
      role="img"
      aria-label="TAD"
      width={showText ? 450 : 180}
      height={100}
      className={clsx('block w-auto max-w-full select-none', className, textColor)}
      style={style}
    >
      <path fill="#FFC400" d="M1 38.5C1 34.5 4 31.25 8 31.25H18.5C22.5 31.25 25.75 34.5 25.75 38.5S22.5 45.25 18.5 45.25H8C4 45.25 1 42.5 1 38.5ZM28.25 16.25C28.25 12.25 31.25 9 35.25 9H59.25C64 3.75 69.5 1 75.5 1H156.5C168.5 1 178 10.5 178 22.5V76C178 88 168.5 97.5 156.5 97.5H75.5C69 97.5 63.25 94.5 59 89.25H35.25C31.25 89.25 28 86.25 28 82.25S31.25 75.5 35.25 75.5H54.5V67.5H21.25C17.25 67.5 14.25 64.25 14.25 60.25S17.25 53.25 21.25 53.25H54.5V45.25H40C36 45.25 33 42.25 33 38.25S36 31.25 40 31.25H54.5V23.25H35.25C31.25 23.25 28.25 20.25 28.25 16.25Z" />
      <path fill="#101010" d="M89.75 29C89.75 23.25 95 20 100.5 23.25L135.5 44.25C140.25 47 140.25 52 135.5 55L100.5 76C95 79.25 89.75 75.75 89.75 70Z" />
      {showText && <path fill={ink} fillRule="evenodd" d="M197.25 8.75H265.75Q272.75 8.75 271 15.25L268.25 27.25Q267.25 32.25 261.75 32.25H241.25L229.25 91Q228.25 96.25 222.5 96.25H207Q200.75 96.25 202.25 89.75L213.25 32.5H193.25Q186 32.5 187.75 25.75L190.75 14.25Q192 8.75 197.25 8.75ZM294.5 8.25H316.5Q322.25 8.25 324.5 15L346.75 89.5Q348.5 96 342 96H324.5Q320 96 318.25 92.5L314.5 80H278.5L271 93Q269 96.25 264.25 96.25H245Q238.5 96.25 242 89.75L288.5 12.25Q291 8.25 294.5 8.25ZM303.25 32.25L288.75 59.5H310.75ZM367.25 8.25H408.25C434 8.25 447.5 24 447.5 48.5C447.5 75.5 428 96 401.5 96H354.25Q346.5 96 348 88.25L359.5 16.25Q361 8.25 367.25 8.25ZM385 30L377.25 72H396C409 72 417 62 417 49C417 37 410.5 30 400 30Z" />}
    </svg>
  );
}
