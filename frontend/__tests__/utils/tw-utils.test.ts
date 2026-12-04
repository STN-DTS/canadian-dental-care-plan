import { describe, expect, it } from 'vitest';

import { cn } from '~/utils/tw-utils';

describe('cn function tests', () => {
  it('should return empty string when no arguments are provided', () => {
    const result = cn();
    expect(result).toEqual('');
  });

  it('should merge class names correctly', () => {
    const result = cn('bg-red hover:bg-dark-red px-2 py-1', 'bg-[#B91C1C] p-3');
    expect(result).toEqual('hover:bg-dark-red bg-[#B91C1C] p-3');
  });

  it('should preserve leading classes alongside font sizes without modifiers', () => {
    expect(cn('leading-6 text-lg')).toEqual('leading-6 text-lg');
    expect(cn('leading-6 text-[1.5rem]')).toEqual('leading-6 text-[1.5rem]');
  });

  it('should let font sizes with line-height modifiers override leading classes', () => {
    expect(cn('leading-6 text-lg/7')).toEqual('text-lg/7');
  });

  it('should handle arrays of class names', () => {
    const result = cn(['text-red-500', 'hover:bg-gray-200'], 'py-2');
    expect(result).toEqual('text-red-500 hover:bg-gray-200 py-2');
  });

  it('should handle objects with true values', () => {
    const result = cn({ 'text-green-500': true, 'hover:text-gray-700': true }, 'mx-auto');
    expect(result).toEqual('text-green-500 hover:text-gray-700 mx-auto');
  });

  it('should handle mixed inputs', () => {
    const result = cn('text-xl', { 'font-bold': true }, ['hover:text-blue-600', 'p-2']);
    expect(result).toEqual('text-xl font-bold hover:text-blue-600 p-2');
  });

  it('should ignore falsy values', () => {
    const result = cn('', undefined, null, false, 0);
    expect(result).toEqual('');
  });

  it('should handle deeply nested arrays and objects', () => {
    const result = cn(['bg-yellow-300', ['rounded-md', { 'text-white': true }]], [{ 'hover:bg-gray-400': true }, 'px-3']);
    expect(result).toEqual('bg-yellow-300 rounded-md text-white hover:bg-gray-400 px-3');
  });
});
