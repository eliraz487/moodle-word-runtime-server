export type AnsWithIdItem = {
  ans_id: string;
  ans: string;
  id?: string | number;
};

export type WordSelectSourceItem = {
  markerText?: string;
  tempText?: string;
  ansWithId?: AnsWithIdItem[];
};
