
export const filterCategoriesByTime = (categories, now = new Date()) => {
  const currentDay = now.toLocaleDateString("en-US", { weekday: "long" });
  const currentTime = now.toTimeString().slice(0, 5);

  const isTimeInSlot = (time, slot) => {
    const [start, end] = slot.split("-");
    return time >= start && time <= end;
  };

  return categories.filter(cat => {
    if (!cat.category_time_slots) return true;
    const dayConfig = cat.category_time_slots[currentDay];
    if (!dayConfig || dayConfig.status !== 1) return false;
    return dayConfig.slots.some(slot => isTimeInSlot(currentTime, slot));
  });
};
