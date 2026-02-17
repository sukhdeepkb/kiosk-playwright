import React from "react";

const variantClasses = {
  ghost: "bg-transparent text-textcolor border border-gray-400 rounded-sm",
  default: "bg-blue-600 hover:bg-blue-700 text-white",
  gray: "bg-[#f6f6f6] md:w-[980px] md:h-[265px] lg:w-[1080px] lg:h-[265px] placeholder-gray-500 font-medium font-outfitmedium text-textcolor",
};

const sizeClasses = {
  sm: "px-2 py-1 text-sm",
  md: "px-4 py-2 text-base",
  lg: "px-6 py-3 text-lg",
  custom: "px-6 py-0 text-3xl",
};

const Dropdown = ({
  variant = "ghost",
  placeholder = "Qty",
  size = "sm",
  className = "",
  children,
  disabled = false,
  value = "",
  onChange,
}) => {
  const baseClasses = `
    rounded font-medium focus:outline-none
    ${variantClasses[variant]}
    ${sizeClasses[size]}
    ${className}
    appearance-none
    bg-transparent
    ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}
  `;

  return (
    <select
      value={value}
      onChange={onChange}
      className={baseClasses}
      disabled={disabled}
    >
      {/* Placeholder */}
      <option value="" disabled hidden>
        {placeholder}
      </option>

      {children}
    </select>
  );
};

export default Dropdown;
